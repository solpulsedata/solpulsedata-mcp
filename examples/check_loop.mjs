// 5-minute check-first polling loop: $0.002 /v1/check on SOL, BTC, ETH, LINK every 5 min (288/day = $0.576/day),
// and /v1/delta ($0.005) ONLY for the assets that changed. Pays in Base USDC via x402, locked to the SolPulseData payee.
//
// npm i @x402/fetch @x402/evm viem
// SOLPULSE_EVM_PRIVATE_KEY=0x<DEDICATED Base hot wallet holding ~$1-2 USDC; no ETH needed>  node check_loop.mjs
// Optional: SOLPULSE_DAILY_BUDGET_USDC (default 1.00), SOLPULSE_INTERVAL_SEC (default 300), SOLPULSE_LOOP_ONCE=1
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const BASE_URL = process.env.SOLPULSE_BASE_URL || "https://solpulsedata.duckdns.org";
const SYMBOLS = ["SOL", "BTC", "ETH", "LINK"];
const PRICE = { check: 0.002, delta: 0.005 };
const BUDGET = Number(process.env.SOLPULSE_DAILY_BUDGET_USDC || "1.00");
const INTERVAL_MS = Number(process.env.SOLPULSE_INTERVAL_SEC || "300") * 1000;

const client = new x402Client();
registerExactEvmScheme(client, { signer: privateKeyToAccount(process.env.SOLPULSE_EVM_PRIVATE_KEY) });
client.registerPolicy((_v, reqs) => reqs.filter((r) => r.network === "eip155:8453" && Number(r.amount) <= 5000 &&
  String(r.payTo).toLowerCase() === "0x6fb695d8b0d318686726681d39d8d7303bac80f4"));      // SolPulseData only, <= $0.005
const payFetch = wrapFetchWithPayment(fetch, client);

let day = new Date().toISOString().slice(0, 10), spent = 0;
async function paid(path, cost) {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; spent = 0; }
  if (spent + cost > BUDGET) throw new Error(`daily budget ${BUDGET} USDC reached`);
  const res = await payFetch(`${BASE_URL}${path}`);
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  spent += cost;
  return res.json();
}

async function tick() {
  const check = await paid(`/v1/check?symbols=${SYMBOLS.join(",")}&window=5m`, PRICE.check);
  if (!check.any_changed) {
    console.log(`${check.as_of} nothing changed (spent today $${spent.toFixed(3)})`);
    return { check, deltas: {} };
  }
  const deltas = {};
  for (const sym of check.changed_symbols) {          // escalate only what moved
    deltas[sym] = await paid(`/v1/delta?symbol=${sym}&window=5m`, PRICE.delta);
    const d = deltas[sym];
    console.log(`${d.as_of} ${sym} ${d.trigger_reason} ${d.price_delta_pct}% dip_bucket=${d.dip_bucket}` +
      (d.next_recommended_route ? ` -> consider ${d.next_recommended_route}` : ""));
  }
  return { check, deltas };                            // your strategy decides what to do next; telemetry, not advice
}

export { tick };
if (process.env.SOLPULSE_LOOP_ONCE === "1") {
  console.log(JSON.stringify(await tick()));
} else {
  for (;;) {
    try { await tick(); } catch (e) { console.error(String(e.message || e)); }   // budget resets at UTC midnight
    await new Promise((r) => setTimeout(r, INTERVAL_MS));
  }
}
