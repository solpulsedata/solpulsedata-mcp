#!/usr/bin/env node
// solpulsedata-mcp: MCP server exposing SolPulseData crypto telemetry as agent tools.
// Paid tools pay per call in USDC on Base via x402 v2 (no account, no API key).
// Spending is capped per call and per session; the payee address is pinned.
// MIT License.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { wrapFetchWithPayment, x402Client, decodePaymentResponseHeader } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";

const VERSION = "0.2.8";
const BASE_URL = (process.env.SOLPULSE_BASE_URL || "https://solpulsedata.duckdns.org").replace(/\/+$/, "");
const NETWORK = "eip155:8453"; // Base mainnet
const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const EXPECTED_PAY_TO = (process.env.SOLPULSE_EXPECTED_PAYTO || "0x6FB695D8B0d318686726681d39D8D7303BAC80f4").toLowerCase();
const MAX_PER_CALL_USDC = Number(process.env.SOLPULSE_MAX_USDC_PER_CALL || "0.05");
const SESSION_BUDGET_USDC = Number(process.env.SOLPULSE_SESSION_BUDGET_USDC || "1.00");
const PRIVATE_KEY = (process.env.SOLPULSE_EVM_PRIVATE_KEY || "").trim();
const SYMBOLS = ["SOL", "BTC", "ETH", "LINK"];
const TIMEOUT_MS = 30000;

const toAtomic = (usd) => BigInt(Math.round(usd * 1e6));
const maxPerCallAtomic = toAtomic(MAX_PER_CALL_USDC);
const budgetAtomic = toAtomic(SESSION_BUDGET_USDC);
let committedAtomic = 0n; // amount authorized this session (signed payments)
let paidCalls = 0;

function fmtUsdc(atomic) {
  return (Number(atomic) / 1e6).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
}

let paidFetch = null;
let walletAddress = null;
if (PRIVATE_KEY) {
  const account = privateKeyToAccount(PRIVATE_KEY.startsWith("0x") ? PRIVATE_KEY : `0x${PRIVATE_KEY}`);
  walletAddress = account.address;
  const client = new x402Client();
  registerExactEvmScheme(client, { signer: account });
  // Only Base USDC, only to the pinned SolPulseData payee, never above the per-call cap.
  client.registerPolicy((_version, reqs) =>
    reqs.filter(
      (r) =>
        r.network === NETWORK &&
        String(r.asset).toLowerCase() === BASE_USDC &&
        String(r.payTo).toLowerCase() === EXPECTED_PAY_TO &&
        BigInt(r.amount) <= maxPerCallAtomic,
    ),
  );
  client.setSpendControls({ maxAmountPerPayment: `$${MAX_PER_CALL_USDC}` });
  client.onBeforePaymentCreation(async ({ selectedRequirements }) => {
    const amount = BigInt(selectedRequirements.amount);
    if (committedAtomic + amount > budgetAtomic) {
      return {
        abort: true,
        reason: `session budget reached: ${fmtUsdc(committedAtomic)} of ${SESSION_BUDGET_USDC} USDC used (raise SOLPULSE_SESSION_BUDGET_USDC to continue)`,
      };
    }
    committedAtomic += amount;
  });
  paidFetch = wrapFetchWithPayment(fetch, client);
}

async function fetchWithTimeout(f, url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await f(url, { headers: { "User-Agent": `solpulsedata-mcp/${VERSION}`, Accept: "application/json" }, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

// Two-line funding + spend-cap guidance, returned whenever no wallet key is set (0.2.8).
function setupLines(price) {
  return [
    "To enable paid calls: create a NEW dedicated Base wallet (never your main wallet), fund it with about 1 USDC " +
      "(no ETH needed for gas), and set SOLPULSE_EVM_PRIVATE_KEY to that wallet's key in this MCP server's env.",
    `Spend caps, enforced before anything is signed: at most ${MAX_PER_CALL_USDC} USDC per call (SOLPULSE_MAX_USDC_PER_CALL) ` +
      `and ${SESSION_BUDGET_USDC} USDC per session (SOLPULSE_SESSION_BUDGET_USDC)` +
      (price ? `; this call costs ${price} USDC.` : "."),
  ];
}

function result(obj, isError = false) {
  return { content: [{ type: "text", text: JSON.stringify(obj, null, 2) }], isError };
}

async function callPaid(path) {
  const url = `${BASE_URL}${path}`;
  if (!paidFetch) {
    // No wallet configured: show the price and payment options without paying.
    const res = await fetchWithTimeout(fetch, url);
    let body = null;
    try { body = await res.json(); } catch { /* ignore */ }
    const base = body && Array.isArray(body.supported) ? body.supported.find((o) => o && o.network === NETWORK) : null;
    let price = null;
    try { price = base && base.amount_atomic ? fmtUsdc(BigInt(base.amount_atomic)) : null; } catch { price = null; }
    return result(
      {
        paid: false,
        status: res.status,
        message:
          "This tool pays per call in USDC on Base via x402. Set SOLPULSE_EVM_PRIVATE_KEY to a funded Base wallet " +
          "(USDC only; no ETH needed for gas) to enable it. Nothing was charged.",
        setup: setupLines(price),
        payment_options: body && body.supported ? body.supported : body,
      },
      true,
    );
  }
  let res;
  try {
    res = await fetchWithTimeout(paidFetch, url);
  } catch (err) {
    return result({ paid: false, error: String(err && err.message ? err.message : err) }, true);
  }
  let body = null;
  const text = await res.text();
  try { body = JSON.parse(text); } catch { body = text; }
  if (!res.ok) {
    return result({ paid: false, status: res.status, response: body }, true);
  }
  paidCalls += 1;
  const receipt = {};
  const header = res.headers.get("payment-response") || res.headers.get("x-payment-response");
  if (header) {
    try {
      const s = decodePaymentResponseHeader(header);
      Object.assign(receipt, { network: s.network, transaction: s.transaction, amount_usdc: s.amount ? fmtUsdc(BigInt(s.amount)) : undefined });
    } catch { /* receipt is informational only */ }
  }
  return result({
    data: body,
    payment: { ...receipt, session_spent_usdc: fmtUsdc(committedAtomic), session_budget_usdc: SESSION_BUDGET_USDC, paid_calls: paidCalls },
  });
}

const server = new McpServer({ name: "solpulsedata", version: VERSION });

server.registerTool(
  "check_assets_changed",
  {
    title: "Did anything change? Cheapest gate for up to 4 assets ($0.002 USDC)",
    description:
      "Cheapest call. Use as the first step of any polling loop: for 1-4 of SOL, BTC, ETH, LINK in ONE call, " +
      "did anything move or change dip bucket in the last 1, 5 or 15 minutes? Returns any_changed, changed_symbols and per-asset " +
      "changed, dip_bucket, trigger_reason (booleans and buckets only, same rule as get_asset_delta) plus next_recommended_route. " +
      "When any_changed is false, stop: nothing needs a deeper call. Only when true, call get_asset_delta for the numbers or " +
      "get_crypto_levels for levels. Costs $0.002 USDC per call, flat for 1-4 symbols (x402, Base). Telemetry only, not advice.",
    inputSchema: {
      symbols: z.array(z.enum(SYMBOLS)).min(1).max(4).default(["SOL"]).describe("1-4 tickers from SOL, BTC, ETH, LINK"),
      window: z.enum(["1m", "5m", "15m"]).default("5m").describe("Look-back window"),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ symbols, window }) => {
    const q = new URLSearchParams({ symbols: (symbols && symbols.length ? symbols : ["SOL"]).join(","), window: window || "5m" });
    return callPaid(`/v1/check?${q}`);
  },
);

server.registerTool(
  "get_solana_movers",
  {
    title: "SOL momentum and unusual movers ($0.005 USDC)",
    description:
      "Broad market scan. Use to see WHAT is moving and how unusually (for a yes/no gate use check_assets_changed, $0.002): SOL on-chain momentum (Raydium V4 vault price) plus " +
      "SOL, BTC, ETH, LINK ranked by how unusual their live 1h move is (z-score vs 72 hourly returns). " +
      "Snapshot at most 15 s old. Costs $0.005 USDC per call (x402, Base). Telemetry only, not advice.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => callPaid("/v1/solana-movers"),
);

server.registerTool(
  "get_asset_delta",
  {
    title: "Did this asset change? Cheap polling check ($0.005 USDC)",
    description:
      "Use after check_assets_changed reports a change, or when you need the number: did one tracked asset move or change dip bucket since 1, 5 or " +
      "15 minutes ago (or a Unix time within 7 days)? Returns changed, price_delta_pct, dip_bucket, trigger_reason and " +
      "next_recommended_route (call get_crypto_levels only when changed is true), plus observation_id and payload_hash. " +
      "Pass the previous observation_id as since_last to compare against your own last paid read. " +
      "Costs $0.005 USDC per call (x402, Base). " +
      "Telemetry only, not advice.",
    inputSchema: {
      symbol: z.enum(SYMBOLS).default("SOL").describe("Ticker: SOL, BTC, ETH or LINK"),
      window: z.enum(["1m", "5m", "15m"]).default("1m").describe("Look-back window (ignored when since is set)"),
      since: z.number().int().min(0).optional().describe("Optional Unix timestamp (seconds) within the last 7 days; overrides window"),
      since_last: z
        .string()
        .regex(/^obs1\.[A-Z]{2,10}\.\d{9,11}\.[0-9a-f]{10}$/)
        .optional()
        .describe("Optional observation_id from your previous get_asset_delta result for the same symbol; compares against that read (do not combine with since)"),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ symbol, window, since, since_last }) => {
    const q = new URLSearchParams({ symbol: symbol || "SOL", window: window || "1m" });
    if (since_last) q.set("since_last", since_last);
    else if (Number.isInteger(since)) q.set("since", String(since));
    return callPaid(`/v1/delta?${q}`);
  },
);

server.registerTool(
  "get_crypto_levels",
  {
    title: "Crypto support/resistance levels ($0.01 USDC)",
    description:
      "Use before a spot buy or sell, or when sizing an entry, to check where SOL, BTC, ETH or LINK trades " +
      "against its 72-hour (72 x 1h candles) floor and ceiling, RSI-14 oversold/overbought, and SMA-200 trend. " +
      "Returns symbol, price_usdc, floor, ceiling, distance_to_floor_pct, distance_to_ceiling_pct, rsi_14, sma_200, " +
      "above_sma_200, dip_score (0-100, higher = deeper dip), warmup_complete, methodology, data_source, timestamp. " +
      "SOL price is read from Raydium V4 vaults on-chain. Costs $0.01 USDC per call (x402, Base). Telemetry only, not advice.",
    inputSchema: { symbol: z.enum(SYMBOLS).default("SOL").describe("Ticker: SOL, BTC, ETH or LINK") },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ symbol }) => callPaid(`/v1/levels?symbol=${encodeURIComponent(symbol || "SOL")}`),
);

server.registerTool(
  "scan_crypto_dips",
  {
    title: "Scan tracked crypto assets for dips ($0.02 USDC)",
    description:
      "Use to find which of SOL, BTC, ETH, LINK are currently inside a computed dip zone (near the 72h floor, " +
      "low RSI-14), ranked by dip_score, in one call instead of four. Returns count and results[] with the same fields as " +
      "get_crypto_levels per asset. count 0 with an empty results[] is a valid paid answer meaning no asset is in a dip at that " +
      "min_score; lower min_score to see shallower dips. Costs $0.02 USDC per call (x402, Base). Telemetry only, not advice.",
    inputSchema: { min_score: z.number().int().min(0).max(100).default(60).describe("Minimum dip_score 0-100 (default 60)") },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ min_score }) => callPaid(`/v1/dipscan?min_score=${Number.isInteger(min_score) ? min_score : 60}`),
);

server.registerTool(
  "get_btc_halving_cycle",
  {
    title: "Bitcoin halving cycle position ($0.02 USDC)",
    description:
      "Use when reasoning about where Bitcoin is in its 4-year halving cycle. Returns last_halving_block, next_halving_block, " +
      "days_since_last_halving, estimated_days_to_next_halving, cycle_progress_pct (fixed 10-minute block-interval estimate " +
      "anchored at block 840,000). Costs $0.02 USDC per call (x402, Base). Estimate only, not advice.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => callPaid("/v1/cycle"),
);

server.registerTool(
  "get_onchain_fx",
  {
    title: "24/7 on-chain EUR/USD and USD/JPY vs ECB ($0.005 USDC)",
    description:
      "Use when you need a live EUR/USD or USD/JPY rate, including weekends and holidays when the ECB reference rate is " +
      "frozen, or want to know whether EURC or JPYC trades at its peg before converting. Reads vetted stablecoin pools " +
      "on-chain (EURC/USDC: Orca Whirlpool on Solana, Uniswap v3 on Base; JPYC/USDC: Uniswap v4 on Ethereum and Polygon), " +
      "takes the median per pair and compares it with the ECB reference via Frankfurter. Returns pairs['EUR/USD'] " +
      "(onchain_usd_per_eur, ecb_usd_per_eur) and pairs['USD/JPY'] (onchain_jpy_per_usd, ecb_jpy_per_usd), each with " +
      "onchain_vs_ecb_pct (peg deviation), venues[], venue_spread_bps, venue_disagreement, plus ecb_reference_date and " +
      "ecb_stale. Costs $0.005 USDC per call (x402, Base). " +
      "Telemetry only, not advice.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => callPaid("/v1/onchain-fx"),
);

server.registerTool(
  "get_swap_cost",
  {
    title: "Pre-swap cost check: price impact, depth and best pool ($0.01 USDC)",
    description:
      "Use right before a swap of SOL, BTC, ETH or LINK to see what a trade of a given USD size will really cost. " +
      "Returns the expected execution price, cost_pct (pool fee plus price impact vs the pool's own mid), vs_reference_pct, " +
      "pool depth, assessment (deep <= 0.30%, ok <= 1%, thin <= 3%, very_thin > 3%) and best_pool, with every verified pool ranked. " +
      "ETH, BTC (cbBTC) and LINK are exact Uniswap v3 QuoterV2 quotes at the latest block; SOL is a Raydium V4 constant-product " +
      "estimate (estimate: true). Excludes gas, MEV, split routing and price movement before your transaction lands. " +
      "Costs $0.01 USDC per call (x402, Base). Telemetry only, not advice.",
    inputSchema: {
      symbol: z.enum(SYMBOLS).default("ETH").describe("Ticker: SOL, BTC, ETH or LINK"),
      size_usd: z.number().min(1).max(1000000).default(1000).describe("Trade size in USD, 1 to 1,000,000"),
      side: z.enum(["buy", "sell"]).default("buy").describe("buy = spend USDC for the asset; sell = sell the asset for USDC"),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ symbol, size_usd, side }) => {
    const size = Number.isFinite(size_usd) ? size_usd : 1000;
    const q = new URLSearchParams({ symbol: symbol || "ETH", size_usd: String(size), side: side || "buy" });
    return callPaid(`/v1/liquidity?${q}`);
  },
);

server.registerTool(
  "get_service_info",
  {
    title: "SolPulseData service info and prices (free)",
    description:
      "Free. Returns the service catalog, prices, tracked symbols, data warmup status, and this MCP server's wallet and " +
      "spending limits. Call this first to check prices and whether paid tools are enabled. Cheapest-first ladder: " +
      "check_assets_changed ($0.002) -> get_asset_delta ($0.005) -> get_crypto_levels ($0.01) / scan_crypto_dips ($0.02). " +
      "Before a swap: get_swap_cost ($0.01).",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => {
    let discovery = null;
    try {
      const res = await fetchWithTimeout(fetch, `${BASE_URL}/v1/discovery`);
      discovery = await res.json();
    } catch (err) {
      discovery = { error: String(err && err.message ? err.message : err) };
    }
    return result({
      mcp: {
        version: VERSION,
        base_url: BASE_URL,
        paid_tools_enabled: Boolean(paidFetch),
        ...(paidFetch ? {} : { setup: setupLines(null) }),
        wallet: walletAddress,
        network: NETWORK,
        pay_to: EXPECTED_PAY_TO,
        max_usdc_per_call: MAX_PER_CALL_USDC,
        session_budget_usdc: SESSION_BUDGET_USDC,
        session_spent_usdc: fmtUsdc(committedAtomic),
      },
      discovery,
    });
  },
);

await server.connect(new StdioServerTransport());
