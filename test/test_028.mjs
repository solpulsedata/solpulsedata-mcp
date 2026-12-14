// 0.2.8 checks: two-line funding + spend-cap guidance when no wallet key is set.
// Local mock server only (SOLPULSE_BASE_URL): never touches the live API, never pays, no key in env.
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const hits = [];
const supported = [
  { scheme: "exact", network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", asset: "EPjF", symbol: "USDC", amount_atomic: "2000" },
  { scheme: "exact", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", symbol: "USDC", amount_atomic: "2000" },
];
const srv = http.createServer((req, res) => {
  hits.push(req.url);
  res.setHeader("content-type", "application/json");
  if (req.url.startsWith("/v1/check")) { res.statusCode = 402; return res.end(JSON.stringify({ x402Version: 2, error: "Payment required", supported })); }
  if (req.url.startsWith("/v1/cycle")) { res.statusCode = 402; return res.end(JSON.stringify({ x402Version: 2, error: "Payment required" })); }
  if (req.url.startsWith("/v1/discovery")) { res.statusCode = 200; return res.end(JSON.stringify({ service: "mock" })); }
  res.statusCode = 404; res.end("{}");
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${srv.address().port}`;

async function start(extra = {}) {
  const env = { ...process.env, SOLPULSE_BASE_URL: base, ...extra };
  delete env.SOLPULSE_EVM_PRIVATE_KEY;
  const t = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("../index.mjs", import.meta.url))], env, stderr: "ignore" });
  const c = new Client({ name: "t028", version: "0" });
  await c.connect(t);
  return c;
}
let pass = 0; const ok = (m) => { pass++; console.log("PASS", m); };
const j = (r) => JSON.parse(r.content[0].text);

const c = await start();
assert.equal(c.getServerVersion().version, "0.2.8"); ok("server version 0.2.8");
const { tools } = await c.listTools(); assert.equal(tools.length, 9); ok("still 9 tools");

const r = await c.callTool({ name: "check_assets_changed", arguments: { symbols: ["SOL", "BTC"], window: "5m" } });
const b = j(r);
assert.equal(r.isError, true); assert.equal(b.paid, false); assert.equal(b.status, 402); ok("no key -> not paid, 402, isError");
assert.match(b.message, /Nothing was charged/); ok("legacy message kept (backward compatible)");
assert.ok(Array.isArray(b.setup) && b.setup.length === 2); ok("setup is exactly two lines");
assert.match(b.setup[0], /NEW dedicated Base wallet/); assert.match(b.setup[0], /never your main wallet/);
assert.match(b.setup[0], /about 1 USDC/); assert.match(b.setup[0], /no ETH needed/); assert.match(b.setup[0], /SOLPULSE_EVM_PRIVATE_KEY/);
ok("line 1: dedicated wallet, ~1 USDC, no ETH, env var name");
assert.match(b.setup[1], /at most 0\.05 USDC per call \(SOLPULSE_MAX_USDC_PER_CALL\)/);
assert.match(b.setup[1], /1 USDC per session \(SOLPULSE_SESSION_BUDGET_USDC\)/);
assert.match(b.setup[1], /enforced before anything is signed/); ok("line 2: default caps + env var names");
assert.match(b.setup[1], /this call costs 0\.002 USDC\.$/); ok("line 2: price taken from the Base option of the 402");
assert.ok(b.setup.every((l) => l.length <= 260)); ok("each line <= 260 chars");
assert.ok(!/0x[0-9a-fA-F]{64}/.test(JSON.stringify(b))); ok("no key material in the reply");

const r2 = await c.callTool({ name: "get_btc_halving_cycle", arguments: {} });
const b2 = j(r2);
assert.equal(b2.setup.length, 2); assert.match(b2.setup[1], /per session \(SOLPULSE_SESSION_BUDGET_USDC\)\.$/); ok("402 without supported[] -> caps line without a price");

const r3 = await c.callTool({ name: "get_service_info", arguments: {} });
const b3 = j(r3);
assert.equal(b3.mcp.paid_tools_enabled, false); assert.equal(b3.mcp.setup.length, 2); assert.equal(b3.mcp.version, "0.2.8"); ok("get_service_info shows setup when no key");
await c.close();

const c2 = await start({ SOLPULSE_MAX_USDC_PER_CALL: "0.01", SOLPULSE_SESSION_BUDGET_USDC: "0.25" });
const b4 = j(await c2.callTool({ name: "check_assets_changed", arguments: { symbols: ["ETH"], window: "1m" } }));
assert.match(b4.setup[1], /at most 0\.01 USDC per call/); assert.match(b4.setup[1], /0\.25 USDC per session/); ok("custom caps reflected");
await c2.close();

srv.close();
console.log(`\n${pass} passed`);
