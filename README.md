# solpulsedata-mcp

MCP server that gives AI agents crypto market telemetry tools: 72-hour support/resistance, RSI-14, SMA-200 and a dip score for SOL, BTC, ETH, XRP, DOGE, LINK and ADA, plus cheap $0.005 movers and change-detection (delta) checks, Bitcoin halving-cycle position, and 24/7 on-chain EUR/USD and USD/JPY rates (EURC and JPYC vs the ECB reference).

Each call is paid with [x402](https://x402.org) in USDC on Base, at $0.005–$0.02 per call. You don't need an account, an API key or a subscription. The data comes from [SolPulseData](https://solpulsedata.duckdns.org).

It works as a **Pre-Trade Safety Gate**: before your agent executes a swap or a dip buy, it checks where price sits against the 72-candle floor, RSI-14 and SMA-200, for a cent.

| Tool | Price | Ask it when… |
|---|---|---|
| `get_crypto_levels` | $0.01 | **Mandatory pre-buy check:** is SOL/BTC/ETH near its 72-candle floor, with RSI-14 and SMA-200 confirmation, before executing a swap? Returns floor, ceiling, distance to each, RSI-14, SMA-200 trend and a 0–100 dip score. |
| `scan_crypto_dips` | $0.02 | **Dip verification gate:** which of SOL, BTC, ETH, XRP, DOGE, LINK, ADA are actually in a dip zone right now, ranked by dip score? One call instead of seven. |
| `get_asset_delta` | $0.005 | **Polling trigger:** did this asset move or change dip bucket in the last 1/5/15 minutes? Escalate to levels only when `changed` is true. |
| `get_solana_movers` | $0.005 | **Momentum check:** is anything moving abnormally right now? SOL on-chain momentum plus all 7 assets ranked by 1h-move z-score. |
| `get_onchain_fx` | $0.005 | **FX check:** what are EUR/USD and USD/JPY right now, even on a weekend, and are EURC and JPYC at their pegs before converting? On-chain EURC pools (Solana, Base) and JPYC pools (Ethereum, Polygon) vs the ECB rate. |
| `get_btc_halving_cycle` | $0.02 | **Cycle context:** where is Bitcoin in its 4-year halving cycle (blocks, days, % progress)? |
| `get_service_info` | free | What do the tools cost, is the data warmed up, and how much of my session budget is left? |

### What a gate costs

| Pattern | Calls | Cost |
|---|---|---|
| `get_asset_delta` every 5 min on one asset | 288/day | **$1.44/day** |
| `get_crypto_levels` before each buy | per trade | $0.01 |
| `scan_crypto_dips` when a dip fires | per event | $0.02 |

Set `SOLPULSE_SESSION_BUDGET_USDC` above your daily spend (for example `2.00`) if the server runs all day; the default `1.00` covers 200 delta polls.

## Install

Claude Desktop, Cursor, Windsurf or any MCP client (`claude_desktop_config.json`, `.cursor/mcp.json`, `~/.codeium/windsurf/mcp_config.json`). A copy-paste file is in [`examples/claude_cursor_mcp.json`](examples/claude_cursor_mcp.json):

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

Copy-paste starting points in [`examples/`](examples/):

| File | What it is |
|---|---|
| [`claude_cursor_mcp.json`](examples/claude_cursor_mcp.json) | MCP config block for Claude Desktop, Cursor and Windsurf (`npx -y solpulsedata-mcp`) |
| [`agent_system_prompt.md`](examples/agent_system_prompt.md) | Drop-in "Pre-Trade Safety Gate" system prompt: verify floor, RSI-14, SMA-200 and dip score before any swap or dip buy |
| [`x402_buyer_loop.py`](examples/x402_buyer_loop.py) | Python buyer loop: polls `/v1/delta` every 5 min ($1.44/day), calls `/v1/levels` ($0.01) or `/v1/dipscan` ($0.02) only when momentum or dip thresholds fire, with a daily budget cap |
| [`x402_buyer_loop.mjs`](examples/x402_buyer_loop.mjs) | Node version of the buyer loop (`@x402/fetch`), restricted to Base USDC and the SolPulseData payee, with a session budget |
| [`dip_scanner.py`](examples/dip_scanner.py), [`dip_scanner.mjs`](examples/dip_scanner.mjs) | One-shot dip scan in Python or Node with a raw x402 client |
