// Offline test for examples/check_loop.mjs: local mock server (no 402, no payment, throwaway key).
import http from "node:http"; import { spawnSync } from "node:child_process"; import assert from "node:assert/strict";
import { generatePrivateKey } from "viem/accounts"; import { fileURLToPath } from "node:url";
const hits = [];
let anyChanged = true;
const srv = http.createServer((req, res) => {
  hits.push(req.url); res.setHeader("content-type", "application/json");
  if (req.url.startsWith("/v1/check")) return res.end(JSON.stringify({ as_of: "t", any_changed: anyChanged, changed_symbols: anyChanged ? ["SOL", "LINK"] : [] }));
  if (req.url.startsWith("/v1/delta")) return res.end(JSON.stringify({ as_of: "t", symbol: new URL(req.url, "http://x").searchParams.get("symbol"), changed: true, trigger_reason: "price_move_down", price_delta_pct: -0.6, dip_bucket: "ELEVATED", next_recommended_route: "/v1/levels?symbol=SOL" }));
  res.statusCode = 404; res.end("{}");
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${srv.address().port}`;
const script = fileURLToPath(new URL("../examples/check_loop.mjs", import.meta.url));
const run = (env) => new Promise((resolve) => { import("node:child_process").then(({ spawn }) => {
  const p = spawn(process.execPath, [script], { env: { ...process.env, SOLPULSE_EVM_PRIVATE_KEY: generatePrivateKey(), SOLPULSE_BASE_URL: url, SOLPULSE_LOOP_ONCE: "1", ...env } });
  let out = "", err = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d)); p.on("close", (code) => resolve({ code, out, err })); }); });
let pass = 0; const ok = (m) => { pass++; console.log("PASS", m); };

let r = await run({});
assert.equal(r.code, 0, r.err);
assert.deepEqual(hits, ["/v1/check?symbols=SOL,BTC,ETH,LINK&window=5m", "/v1/delta?symbol=SOL&window=5m", "/v1/delta?symbol=LINK&window=5m"]); ok("changed: 1 check (4 assets) then delta only for SOL and LINK");
const last = JSON.parse(r.out.trim().split("\n").pop()); assert.deepEqual(Object.keys(last.deltas), ["SOL", "LINK"]); ok("returns check + per-symbol deltas");
hits.length = 0; anyChanged = false; r = await run({});
assert.equal(r.code, 0); assert.deepEqual(hits, ["/v1/check?symbols=SOL,BTC,ETH,LINK&window=5m"]); ok("unchanged: exactly one $0.002 call, no escalation");
hits.length = 0; anyChanged = true; r = await run({ SOLPULSE_DAILY_BUDGET_USDC: "0.005" });
assert.notEqual(r.code, 0); assert.match(r.err, /daily budget/); assert.deepEqual(hits, ["/v1/check?symbols=SOL,BTC,ETH,LINK&window=5m"]); ok("budget cap stops escalation before overspend");
srv.close(); console.log(`ALL ${pass} PASSED`);
