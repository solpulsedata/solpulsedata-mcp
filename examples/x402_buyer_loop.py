# SolPulseData x402 buyer loop (Python): a pre-trade safety gate for one asset.
#
#   Every 5 minutes: GET /v1/delta  ($0.005)   -> 288 calls/day = $1.44/day
#   Only when delta fires (changed is true); nothing else is bought on a quiet poll:
#     price moved past the server threshold          -> GET /v1/levels  ($0.01)  floor, RSI-14, SMA-200, dip_score
#     dip bucket changed, or moved while ELEVATED/EXTREME -> GET /v1/dipscan ($0.02)  every asset in a dip zone, ranked
#   A bucket that merely stays ELEVATED/EXTREME between polls does not trigger anything, so $1.44/day is the floor.
#
# Pays USDC on Base via x402. No account or API key. Your wallet needs no ETH (the facilitator pays gas).
#
#   pip install "x402[evm,httpx]" eth-account
#   PRIVATE_KEY=0x...  python x402_buyer_loop.py           # dedicated hot wallet holding a few dollars of USDC on Base
#
# Optional env:
#   SYMBOL=SOL              SOL, BTC, ETH, XRP, DOGE, LINK or ADA
#   POLL_SECONDS=300        delta poll interval (300 s = 5 min)
#   MIN_DIP_SCORE=60        dipscan threshold (0-100)
#   DAILY_BUDGET_USDC=2.00  hard stop for this process per UTC day
#   ONCE=1                  run a single cycle and exit
#
# Output is computed telemetry, not financial advice. Your agent decides what to do with it.
import asyncio, os, time
from datetime import datetime, timezone

from eth_account import Account
from x402 import x402Client
from x402.http.clients import wrapHttpxWithPayment
from x402.mechanisms.evm.exact.register import register_exact_evm_client
from x402.mechanisms.evm.signers import EthAccountSigner

BASE = os.environ.get("SOLPULSE_BASE_URL", "https://solpulsedata.duckdns.org").rstrip("/")
SYMBOL = os.environ.get("SYMBOL", "SOL").upper()
POLL_SECONDS = int(os.environ.get("POLL_SECONDS", "300"))
MIN_DIP_SCORE = int(os.environ.get("MIN_DIP_SCORE", "60"))
DAILY_BUDGET = float(os.environ.get("DAILY_BUDGET_USDC", "2.00"))
ONCE = os.environ.get("ONCE") == "1"

PRICE = {"/v1/delta": 0.005, "/v1/levels": 0.01, "/v1/dipscan": 0.02}
HOT_BUCKETS = {"ELEVATED", "EXTREME"}

spent = {"day": None, "usdc": 0.0}


def log(msg):
    print(f"{datetime.now(timezone.utc):%Y-%m-%d %H:%M:%SZ} {msg}", flush=True)


async def paid_get(http, path, params):
    today = datetime.now(timezone.utc).date()
    if spent["day"] != today:
        spent.update(day=today, usdc=0.0)
    cost = PRICE[path]
    if spent["usdc"] + cost > DAILY_BUDGET + 1e-9:
        raise RuntimeError(f"daily budget reached ({spent['usdc']:.3f} of {DAILY_BUDGET} USDC); not calling {path}")
    r = await http.get(f"{BASE}{path}", params=params)
    if r.status_code == 402:
        raise RuntimeError(f"{path} still 402 after payment attempt: {r.text[:300]}")
    r.raise_for_status()
    spent["usdc"] += cost
    return r.json()


def gate_from_levels(lv):
    """Pre-trade safety gate: the three checks an agent should see before a spot buy."""
    near_floor = lv.get("distance_to_floor_pct") is not None and lv["distance_to_floor_pct"] <= 3.0
    oversold = lv.get("rsi_14") is not None and lv["rsi_14"] < 30
    trend_ok = bool(lv.get("above_sma_200"))
    passed = sum([near_floor, oversold, trend_ok])
    return passed, f"near_floor={near_floor} rsi_14<30={oversold} above_sma_200={trend_ok}"


async def cycle(http):
    d = await paid_get(http, "/v1/delta", {"symbol": SYMBOL, "window": "5m"})
    log(f"delta {SYMBOL}: price={d.get('price_usd')} Δ={d.get('price_delta_pct')}% bucket={d.get('dip_bucket')} "
        f"changed={d.get('changed')} reason={d.get('trigger_reason')}")
    if d.get("changed") is not True:
        return  # quiet poll: an unchanged (even ELEVATED/EXTREME) bucket is not new information

    if d.get("trigger_reason") in ("price_move_up", "price_move_down"):
        lv = await paid_get(http, "/v1/levels", {"symbol": SYMBOL})
        passed, detail = gate_from_levels(lv)
        log(f"levels {SYMBOL}: price={lv.get('price_usdc')} floor={lv.get('floor')} ceiling={lv.get('ceiling')} "
            f"rsi_14={lv.get('rsi_14')} sma_200={lv.get('sma_200')} dip_score={lv.get('dip_score')}")
        log(f"GATE {SYMBOL}: {passed}/3 checks passed ({detail})")

    if d.get("dip_bucket") in HOT_BUCKETS or d.get("trigger_reason") == "dip_bucket_change":
        ds = await paid_get(http, "/v1/dipscan", {"min_score": MIN_DIP_SCORE})
        log(f"dipscan: {ds.get('count')} asset(s) with dip_score >= {MIN_DIP_SCORE}")
        for a in ds.get("results", []):
            log(f"  {a['symbol']:5} dip_score={a['dip_score']:3} price={a['price_usdc']} floor={a['floor']} "
                f"rsi_14={a['rsi_14']} above_sma_200={a['above_sma_200']}")


async def main():
    key = os.environ.get("PRIVATE_KEY")
    if not key:
        raise SystemExit("Set PRIVATE_KEY to a dedicated Base hot wallet. Try `curl -i "
                         f"\"{BASE}/v1/delta?symbol={SYMBOL}\"` first to see the free 402 quote.")
    client = register_exact_evm_client(x402Client(), EthAccountSigner(Account.from_key(key)), networks="eip155:8453")
    log(f"polling /v1/delta for {SYMBOL} every {POLL_SECONDS}s "
        f"(~${PRICE['/v1/delta'] * 86400 / POLL_SECONDS:.2f}/day base cost; daily cap ${DAILY_BUDGET:.2f})")
    async with wrapHttpxWithPayment(client, timeout=30) as http:
        while True:
            started = time.monotonic()
            try:
                await cycle(http)
            except Exception as e:  # keep polling on transient errors; stop on budget
                log(f"error: {e}")
                if "daily budget reached" in str(e) and ONCE:
                    break
            if ONCE:
                break
            await asyncio.sleep(max(0, POLL_SECONDS - (time.monotonic() - started)))


if __name__ == "__main__":
    asyncio.run(main())
