// npm i @x402/fetch @x402/evm viem      SOLPULSE_EVM_PRIVATE_KEY=0x<DEDICATED Base wallet holding ~$1 USDC; no ETH needed>
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";
const client = new x402Client();
registerExactEvmScheme(client, { signer: privateKeyToAccount(process.env.SOLPULSE_EVM_PRIVATE_KEY) });
client.registerPolicy((_v, reqs) => reqs.filter((r) => r.network === "eip155:8453" && Number(r.amount) <= 10000 &&
  String(r.payTo).toLowerCase() === "0x6fb695d8b0d318686726681d39d8d7303bac80f4"));      // SolPulseData only, <= $0.01
const payFetch = wrapFetchWithPayment(fetch, client);
console.log(await (await payFetch("https://solpulsedata.duckdns.org/v1/solana-movers")).json());   // $0.005
