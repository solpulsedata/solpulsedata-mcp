// examples/x402_buyer_loop.mjs
// Polls /v1/delta ($0.002) every 5 minutes. When it reports a change, it also buys /v1/levels ($0.002) and /v1/dipscan ($0.003).
// Needs a dedicated Base wallet holding USDC (no ETH needed). Set SOLPULSE_EVM_PRIVATE_KEY in your environment. Never paste the key into this file.
// Run with: node x402_buyer_loop.mjs  (after npm install @x402/fetch @x402/evm viem)
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const BASE_URL = (process.env.SOLPULSE_BASE_URL || "https://solpulsedata.duckdns.org").replace(/\/+$/, "");
const NETWORK = "eip155:8453";
const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const PAY_TO = "0x6FB695D8B0d318686726681d39D8D7303BAC80f4".toLowerCase();
const KEY = (process.env.SOLPULSE_EVM_PRIVATE_KEY || "").trim();
const BUDGET_USDC = Number(process.env.SOLPULSE_SESSION_BUDGET_USDC || "1.00");
const INTERVAL_MS = 5 * 60 * 1000;

if (!KEY) throw new Error("Set SOLPULSE_EVM_PRIVATE_KEY first");
const account = privateKeyToAccount(KEY.startsWith("0x") ? KEY : `0x${KEY}`);
const client = new x402Client();
registerExactEvmScheme(client, { signer: account });
client.registerPolicy((_v, reqs) =>
  reqs.filter((r) => r.network === NETWORK && String(r.asset).toLowerCase() === BASE_USDC && String(r.payTo).toLowerCase() === PAY_TO),
                      );
const payFetch = wrapFetchWithPayment(fetch, client);

let spent = 0;
async function paid(path, price) {
  if (spent + price > BUDGET_USDC) throw new Error(`session budget reached: ${spent.toFixed(3)} of ${BUDGET_USDC} USDC used`);
  const res = await payFetch(`${BASE_URL}${path}`, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`${path} returned HTTP ${res.status}`);
  spent += price;
  return res.json();
}

async function tick() {
  const delta = await paid("/v1/delta?symbol=SOL&window=5m", 0.002);
  console.log(new Date().toISOString(), "delta changed:", delta.changed, delta.trigger_reason ?? "");
  if (delta.changed === true) {
    const levels = await paid("/v1/levels?symbol=SOL", 0.002);
    const dips = await paid("/v1/dipscan?min_score=60", 0.003);
    console.log("levels:", JSON.stringify(levels));
    console.log("dipscan count:", dips.count);
  }
  console.log("spent this session (USDC):", spent.toFixed(3));
}

async function main() {
  for (;;) {
    try {
      await tick();
    } catch (err) {
      console.error(err.message);
      if (String(err.message).startsWith("session budget")) break;
    }
    await new Promise((r) => setTimeout(r, INTERVAL_MS));
  }
}

main();
