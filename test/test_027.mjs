// 0.2.7 checks for get_swap_cost: schema, local validation, exact query string, no payment without a wallet.
// Runs against a local mock server (SOLPULSE_BASE_URL), so it never touches the live API and never pays.
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const hits = [];
const srv = http.createServer((req, res) => {
  hits.push(req.url);
  res.setHeader("content-type", "application/json");
  if (req.url.startsWith("/v1/liquidity")) { res.statusCode = 402; return res.end(JSON.stringify({ x402Version: 2, error: "Payment required" })); }
  res.statusCode = 404; res.end("{}");
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${srv.address().port}`;

const env = { ...process.env, SOLPULSE_BASE_URL: base };
delete env.SOLPULSE_EVM_PRIVATE_KEY; // never pays
const t = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("../index.mjs", import.meta.url))], env, stderr: "ignore" });
const c = new Client({ name: "t027", version: "0" });
await c.connect(t);
let pass = 0; const ok = (m) => { pass++; console.log("PASS", m); };

assert.equal(c.getServerVersion().version, "0.5.3"); ok("server version 0.5.3");
const { tools } = await c.listTools(); const by = Object.fromEntries(tools.map((x) => [x.name, x]));
assert.equal(tools.length, 27); ok("27 tools");
const sc = by.get_swap_cost; assert.ok(sc, "get_swap_cost exists"); ok("get_swap_cost registered");
const p = sc.inputSchema.properties;
assert.deepEqual(p.symbol.enum, ["SOL", "BTC", "ETH", "LINK"]); ok("symbol enum = 4 assets");
assert.equal(p.symbol.default, "ETH"); ok("symbol default ETH (same as the API)");
assert.equal(p.size_usd.type, "number"); assert.equal(p.size_usd.minimum, 1); assert.equal(p.size_usd.maximum, 1000000); assert.equal(p.size_usd.default, 1000); ok("size_usd number 1..1,000,000 default 1000");
assert.deepEqual(p.side.enum, ["buy", "sell"]); assert.equal(p.side.default, "buy"); ok("side enum buy/sell default buy");
assert.equal(sc.annotations.readOnlyHint, true); ok("readOnlyHint");
assert.match(sc.title, /\$0\.002/); assert.match(sc.description, /\$0\.002 USDC/); ok("price $0.002 stated in title and description");
for (const bad of ["XRP", "DOGE", "ADA"]) assert.ok(!JSON.stringify(sc).includes(bad)); ok("no retired tickers");
assert.match(by.get_service_info.description, /get_swap_cost \(\$0\.002\)/); ok("service_info ladder mentions get_swap_cost");

for (const a of [{ symbol: "XRP" }, { size_usd: 0 }, { size_usd: 2000000 }, { size_usd: "5000" }, { side: "hold" }]) {
  const before = hits.length; let rejected = false;
  try { const r = await c.callTool({ name: "get_swap_cost", arguments: a }); rejected = Boolean(r.isError) && /invalid|validation|enum|expected|too_small|too_big|number/i.test(r.content?.[0]?.text || ""); } catch { rejected = true; }
  assert.ok(rejected, JSON.stringify(a)); assert.equal(hits.length, before, "no request for invalid input " + JSON.stringify(a));
  ok(`rejected locally, no request sent: ${JSON.stringify(a)}`);
}

const r1 = await c.callTool({ name: "get_swap_cost", arguments: {} });
assert.equal(hits.at(-1), "/v1/liquidity?symbol=ETH&size_usd=1000&side=buy"); ok("defaults -> " + hits.at(-1));
const j1 = JSON.parse(r1.content[0].text);
assert.equal(r1.isError, true); assert.equal(j1.paid, false); assert.equal(j1.status, 402); assert.match(j1.message, /Nothing was charged/); ok("no wallet: 402 returned, paid=false, nothing charged");

await c.callTool({ name: "get_swap_cost", arguments: { symbol: "SOL", size_usd: 25000.5, side: "sell" } });
assert.equal(hits.at(-1), "/v1/liquidity?symbol=SOL&size_usd=25000.5&side=sell"); ok("explicit args -> " + hits.at(-1));

await c.close(); srv.close();
console.log(`ALL ${pass} PASSED`);
