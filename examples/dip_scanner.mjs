// SolPulseData x402 dip scanner (TypeScript/Node). Pays $0.003 USDC on Base per scan; no account or API key.
// npm install @x402/fetch @x402/evm viem     |  env: PRIVATE_KEY=0x... (Base wallet holding a little USDC)
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const BASE = process.env.SOLPULSE_BASE_URL || "https://solpulsedata.duckdns.org";
const client = new x402Client();
registerExactEvmScheme(client, { signer: privateKeyToAccount(process.env.PRIVATE_KEY) });
const fetchPaid = wrapFetchWithPayment(fetch, client);

const res = await fetchPaid(`${BASE}/v1/dipscan?min_score=60`);
if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
const data = await res.json();
console.log(`${data.count} of ${data.tracked_symbols.length} assets in a dip zone (dip_score >= ${data.min_dip_score})`);
for (const a of data.results) {
  console.log(`${a.symbol.padEnd(5)} dip_score=${a.dip_score}  price=${a.price_usdc}  floor=${a.floor}  rsi_14=${a.rsi_14}  above_sma_200=${a.above_sma_200}`);
}
