# pip install "x402[svm,httpx]"    SOLANA_PAYER_KEY=<base58 key of a DEDICATED wallet holding ~$1 USDC on Solana>
import asyncio, os
from x402 import x402Client, max_amount
from x402.http.clients import wrapHttpxWithPayment
from x402.mechanisms.svm import KeypairSigner, SOLANA_MAINNET_CAIP2
from x402.mechanisms.svm.exact.register import register_exact_svm_client
ours = lambda v, reqs: [r for r in reqs if r.pay_to == "EdW5Po6qGC3KxcAyugYHrBC891ctL54UMseWaqaLugV6"]  # pay SolPulseData only
client = register_exact_svm_client(x402Client(), KeypairSigner.from_base58(os.environ["SOLANA_PAYER_KEY"]),
                                   networks=SOLANA_MAINNET_CAIP2, policies=[ours, max_amount(10_000)])  # <= $0.01/call
async def main():
    async with wrapHttpxWithPayment(client, timeout=30) as http:
        print((await http.get("https://solpulsedata.duckdns.org/v1/onchain-fx")).json())   # $0.005
asyncio.run(main())
