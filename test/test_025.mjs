// 0.2.5 checks: 4-asset schemas, no retired tickers, version, invalid symbol rejected before any payment.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
const env = { ...process.env }; delete env.SOLPULSE_EVM_PRIVATE_KEY;   // never pays
const t = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("../index.mjs", import.meta.url))], env, stderr: "ignore" });
const c = new Client({ name: "t025", version: "0" }); await c.connect(t);
let pass = 0; const ok = (m) => { pass++; console.log("PASS", m); };
const PKG = JSON.parse(await (await import("node:fs/promises")).readFile(new URL("../package.json", import.meta.url), "utf8")).version;
assert.equal(c.getServerVersion().version, PKG); ok("server version == package.json " + PKG);
const { tools } = await c.listTools(); const by = Object.fromEntries(tools.map((x) => [x.name, x]));
assert.equal(tools.length, 27); ok("27 tools (22 paid routes, 4 free, service info): " + tools.map((x) => x.name).join(","));
const all = JSON.stringify(tools);
for (const bad of ["XRP", "DOGE", "ADA", "1-7", "seven"]) assert.ok(!all.includes(bad), bad); ok("no XRP/DOGE/ADA/1-7/seven in any tool metadata");
const chk = by.check_assets_changed.inputSchema.properties.symbols;
assert.deepEqual(chk.items.enum, ["SOL", "BTC", "ETH", "LINK"]); assert.equal(chk.maxItems, 4); assert.equal(chk.minItems, 1); ok("check_assets_changed enum SOL,BTC,ETH,LINK max 4");
for (const n of ["get_asset_delta", "get_crypto_levels"]) { assert.deepEqual(by[n].inputSchema.properties.symbol.enum, ["SOL", "BTC", "ETH", "LINK"]); ok(n + " enum 4 assets"); }
for (const [n, a] of [["check_assets_changed", { symbols: ["XRP"] }], ["check_assets_changed", { symbols: ["SOL", "BTC", "ETH", "LINK", "SOL"] }], ["get_crypto_levels", { symbol: "DOGE" }], ["get_asset_delta", { symbol: "ADA" }]]) {
  let rejected = false; try { const r = await c.callTool({ name: n, arguments: a }); rejected = Boolean(r.isError) && /invalid|validation|enum|expected/i.test(r.content?.[0]?.text || ""); } catch { rejected = true; }
  assert.ok(rejected, n + JSON.stringify(a)); ok(`rejected locally: ${n} ${JSON.stringify(a)}`);
}
const info = await c.callTool({ name: "get_service_info", arguments: {} }); const j = JSON.parse(info.content[0].text);
assert.deepEqual(j.discovery.tracked_assets, ["SOL", "BTC", "ETH", "LINK"]); ok("free get_service_info: live server tracked_assets == client enum");
await c.close(); console.log(`ALL ${pass} PASSED`);
