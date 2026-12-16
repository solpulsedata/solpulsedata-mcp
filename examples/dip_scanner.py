# SolPulseData x402 dip scanner (Python). Pays $0.003 USDC on Base per scan; no account or API key.
# pip install "x402[evm,httpx]" eth-account     |  env: PRIVATE_KEY=0x... (Base wallet holding a little USDC)
import asyncio, os
from eth_account import Account
from x402 import x402Client
from x402.http.clients import wrapHttpxWithPayment
from x402.mechanisms.evm.exact.register import register_exact_evm_client
from x402.mechanisms.evm.signers import EthAccountSigner

BASE = os.environ.get("SOLPULSE_BASE_URL", "https://solpulsedata.duckdns.org")

async def main():
    client = register_exact_evm_client(x402Client(), EthAccountSigner(Account.from_key(os.environ["PRIVATE_KEY"])), networks="eip155:8453")
    async with wrapHttpxWithPayment(client, timeout=30) as http:
        r = await http.get(f"{BASE}/v1/dipscan", params={"min_score": 60})
        r.raise_for_status()
        data = r.json()
        print(f'{data["count"]} of {len(data["tracked_symbols"])} assets in a dip zone (dip_score >= {data["min_dip_score"]})')
        for a in data["results"]:
            print(f'{a["symbol"]:5} dip_score={a["dip_score"]:3}  price={a["price_usdc"]}  floor={a["floor"]}  rsi_14={a["rsi_14"]}  above_sma_200={a["above_sma_200"]}')

asyncio.run(main())
