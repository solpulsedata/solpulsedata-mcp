# solpulsedata-mcp

MCP server that gives AI agents crypto market telemetry tools: 72-hour support/resistance, RSI-14, SMA-200 and a dip score for SOL, BTC, ETH, XRP, DOGE, LINK and ADA, plus cheap $0.005 movers and change-detection (delta) checks and Bitcoin halving-cycle position.

Each call is paid with [x402](https://x402.org) in USDC on Base, at $0.01–$0.02 per call. You don't need an account, an API key or a subscription. The data comes from [SolPulseData](https://solpulsedata.duckdns.org).

| Tool | Price | Use it to |
|---|---|---|
| `get_solana_movers` | $0.005 | cheapest first look: SOL on-chain momentum plus the 7 assets ranked by how unusual their 1h move is |
| `get_asset_delta` | $0.005 | polling check: did one asset move or change dip bucket in the last 1/5/15 min? |
| `get_crypto_levels` | $0.01 | check one asset's 72h floor/ceiling, RSI-14, SMA-200 trend and dip score before a spot buy or sell |
| `scan_crypto_dips` | $0.02 | rank all 7 tracked assets currently inside a dip zone in one call |
| `get_btc_halving_cycle` | $0.02 | see where Bitcoin is in its halving cycle (blocks, days, % progress) |
| `get_service_info` | free | read prices, warmup status and this server's spending limits |

## Install

Claude Desktop, Cursor or any MCP client (`claude_desktop_config.json`, `.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "solpulsedata": {
      "command": "npx",
      "args": ["-y", "solpulsedata-mcp"],
      "env": {
        "SOLPULSE_EVM_PRIVATE_KEY": "0x...",
        "SOLPULSE_SESSION_BUDGET_USDC": "1.00"
      }
    }
  }
}
```

Without `SOLPULSE_EVM_PRIVATE_KEY` the server still runs: `get_service_info` works, and the paid tools return their price and payment options without charging anything.

## Wallet and safety

- **Use a dedicated hot wallet** holding only a few dollars of USDC on Base. You don't need ETH: the x402 facilitator pays gas.
- **The private key stays on your machine.** It only signs an EIP-3009 USDC authorization for the exact price of each call.
- **Hard limits, all enforced before anything is signed:**

  | Env var | Default | What it limits |
  |---|---|---|
  | `SOLPULSE_MAX_USDC_PER_CALL` | 0.05 | the most any one call can cost |
  | `SOLPULSE_SESSION_BUDGET_USDC` | 1.00 | total spend per server process |

  Payment is also restricted to Base USDC, and only to the SolPulseData payee address `0x6FB695D8B0d318686726681d39D8D7303BAC80f4`.

## Example output (`get_crypto_levels`, symbol SOL)

Illustrative values (the server's published Bazaar example):

```json
{ "symbol": "SOL", "price_usdc": 72.45, "floor": 68.1, "ceiling": 79.8,
  "rsi_14": 34.2, "sma_200": 70.858, "dip_score": 68, "warmup_complete": true }
```

The full response also includes `mint`, `distance_to_floor_pct`, `distance_to_ceiling_pct`, `above_sma_200`, `recorded_candles`, `candle_timeframe`, `window_candles`, `methodology`, `data_source`, `timestamp` and `disclaimer`. `scan_crypto_dips` returns `count` and `results[]` with these fields for each asset.

The SOL price is read on-chain from Raydium V4 pool vaults. The other assets use USD spot prices with self-recorded hourly candles. This is computed telemetry only, not financial advice.

## Links

- API discovery: https://solpulsedata.duckdns.org/.well-known/x402.json
- LLM guide: https://solpulsedata.duckdns.org/llms.txt
- OpenAPI: https://solpulsedata.duckdns.org/openapi.json

MIT License.

## Examples

`examples/` has standalone dip-scanner scripts in Python (`dip_scanner.py`) and Node (`dip_scanner.mjs`) that call the API directly with an x402 client.
