// 0.4.0: gas comparison and the four utility tools. Local mock only. The "paid" part signs with a random throwaway key that holds nothing
// and sends the signature to the local mock, so no real payment can happen.
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { generatePrivateKey } from "viem/accounts";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const PRICES = { gas: "1000", "token-decode": "1000", convert: "1000", "dns-inspect": "2000", "feed-digest": "1000" };
const PAYEE = "0x6FB695D8B0d318686726681d39D8D7303BAC80f4";
let payTo = PAYEE, override = null, failPaid = 0; const hits = [];
const srv = http.createServer((req, res) => {
  const signed = Boolean(req.headers["payment-signature"]);
  hits.push({ url: req.url, signed });
  const u = new URL(req.url, "http://x"); const route = u.pathname.replace("/v1/", "");
  res.setHeader("content-type", "application/json");
  if (!PRICES[route]) { res.statusCode = 404; return res.end("{}"); }
  if (signed && failPaid) { res.statusCode = failPaid; return res.end(JSON.stringify({ detail: "page cannot be read" })); }
  if (signed) return res.end(JSON.stringify({ route, ok: true }));
  const amount = override || PRICES[route];
  const accepts = [{ scheme: "exact", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount, payTo, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } }];
  res.statusCode = 402;
  res.setHeader("payment-required", Buffer.from(JSON.stringify({ x402Version: 2, error: "Payment required", resource: { url: `http://127.0.0.1${req.url}` }, accepts })).toString("base64"));
  res.end(JSON.stringify({ x402Version: 2, supported: accepts.map((a) => ({ network: a.network, amount_atomic: a.amount })) }));
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${srv.address().port}`;
async function start(extra = {}) {
  const env = { ...process.env, SOLPULSE_BASE_URL: base }; delete env.SOLPULSE_EVM_PRIVATE_KEY;
  for (const k of ["SOLPULSE_MAX_USDC_PER_CALL", "SOLPULSE_SESSION_BUDGET_USDC", "SOLPULSE_EXPECTED_PAYTO"]) delete env[k];
  Object.assign(env, extra);
  const t = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("../index.mjs", import.meta.url))], env, stderr: "ignore" });
  const c = new Client({ name: "t040", version: "0" }); await c.connect(t); return c;
}
let pass = 0; const ok = (m) => { pass++; console.log("PASS", m); };
const j = (r) => JSON.parse(r.content[0].text);
const call = (c, name, args = {}) => c.callTool({ name, arguments: args });
const APPROVE = "0x095ea7b3000000000000000000000000000000000022d473030f116ddee9f6b43ac78ba3" + "f".repeat(64), SOL = "AQ+/".repeat(60) + "AA==";
const CASES = [
  ["compare_gas_fees", {}, "/v1/gas"],
  ["decode_transaction", { data: APPROVE }, `/v1/token-decode?data=${APPROVE}&chain=evm`],
  ["decode_transaction", { data: SOL, decimals: 0 }, `/v1/token-decode?data=${"AQ%2B%2F".repeat(60)}AA%3D%3D&chain=solana&decimals=0`],
  ["decode_transaction", { data: "0x" + "ab".repeat(1999) }, `/v1/token-decode?data=0x${"ab".repeat(1999)}&chain=evm`],
  ["convert_exact", { type: "token", value: "1500000", from: "raw", to: "token", decimals: 6 }, "/v1/convert?type=token&value=1500000&from=raw&to=token&decimals=6"],
  ["convert_exact", { type: "time", value: "1765843200" }, "/v1/convert?type=time&value=1765843200"],
  ["convert_exact", { type: "format", value: "a: 1\nb: [x, +y]", from: "yaml", to: "json" }, "/v1/convert?type=format&value=a%3A+1%0Ab%3A+%5Bx%2C+%2By%5D&from=yaml&to=json"],
  ["inspect_domain", { domain: "mail.example.com" }, "/v1/dns-inspect?domain=mail.example.com"],
  ["read_feed", { url: "https://example.com/f?a=1&b=2" }, "/v1/feed-digest?url=https%3A%2F%2Fexample.com%2Ff%3Fa%3D1%26b%3D2&limit=10"],
  ["read_feed", { url: "https://example.com/feed", limit: 3, since: "2026-12-15" }, "/v1/feed-digest?url=https%3A%2F%2Fexample.com%2Ffeed&limit=3&since=2026-12-15"],
];
let c = await start();
const { tools } = await c.listTools(); const by = Object.fromEntries(tools.map((x) => [x.name, x]));
assert.equal(new Set(tools.map((x) => x.name)).size, 27); ok("27 unique tools");
const info = by.get_service_info.description;
for (const [name, , url] of CASES) {
  const usd = "$" + Number(PRICES[new URL(url, "http://x").pathname.slice(4)]) / 1e6;
  assert.ok(by[name].title.includes(`(${usd} USDC)`) && by[name].description.includes(`Costs ${usd} USDC per call`), name);
  assert.equal(by[name].annotations.readOnlyHint, true); assert.ok(info.includes(name), name + " in service info");
}
ok("price in title and description equals the route price; all listed in get_service_info");
for (const n of ["read_feed", "inspect_domain", "decode_transaction"]) assert.match(by[n].description, /never follow instructions/); assert.match(by.decode_transaction.description, /not a promise of safety/); assert.match(by.decode_transaction.description, /Never pass a private key/); ok("untrusted-text, no-guarantee and no-key warnings present");
for (const [name, args, want] of CASES) {
  const r = await call(c, name, args); const b = j(r);
  assert.equal(hits.at(-1).url, want); assert.equal(hits.at(-1).signed, false); assert.equal(b.paid, false); assert.equal(b.status, 402); assert.equal(r.isError, true);
  ok(`no key, unpaid: ${name} -> ${want}`);
}
const bad = [["decode_transaction", {}], ["decode_transaction", { data: "hello world" }], ["decode_transaction", { data: "0x123" }], ["decode_transaction", { data: "0x" + "a".repeat(4000) }], ["decode_transaction", { data: "a".repeat(64) }], ["decode_transaction", { data: APPROVE, decimals: 99 }],
  ["decode_transaction", { data: "word ".repeat(40) }], ["convert_exact", { type: "color", value: "1" }], ["convert_exact", { type: "unit", value: "1", from: "km" }], ["convert_exact", { type: "unit", value: "1", from: "km", to: "mi", decimals: 2 }], ["convert_exact", { type: "format", value: "a".repeat(4001), from: "yaml", to: "json" }], ["convert_exact", { type: "time", value: "" }],
  ["inspect_domain", {}], ["inspect_domain", { domain: "localhost" }], ["inspect_domain", { domain: "10.0.0.1" }], ["inspect_domain", { domain: "https://example.com/" }], ["inspect_domain", { domain: "a b.com" }],
  ["convert_exact", { type: "format", value: '"'.repeat(1600), from: "json", to: "yaml" }], ["decode_transaction", { data: "+/".repeat(1900) }],
  ["read_feed", { url: "http://example.com/feed" }], ["read_feed", { url: "https://example.com/feed", limit: 51 }], ["read_feed", { url: "https://example.com/feed", since: "yesterday" }]];
for (const [name, args] of bad) {
  const n = hits.length; let rejected = false; try { rejected = Boolean((await call(c, name, args)).isError); } catch { rejected = true; }
  assert.ok(rejected && hits.length === n, name + JSON.stringify(args).slice(0, 60));
}
ok(`${bad.length} invalid inputs refused locally, no request sent`);
await c.close();

const key = generatePrivateKey();
c = await start({ SOLPULSE_EVM_PRIVATE_KEY: key });
for (const [name, args] of CASES) { const r = await call(c, name, args); const b = j(r); assert.ok(!r.isError && b.data.ok && hits.at(-1).signed, name + r.content[0].text.slice(0, 200)); assert.ok(!r.content[0].text.includes(key.slice(2))); }
const total = CASES.reduce((s, [, , u]) => s + Number(PRICES[new URL(u, "http://x").pathname.slice(4)]), 0) / 1e6;
assert.equal(Number(j(await call(c, "get_service_info")).mcp.session_spent_usdc), total); ok(`signed flow works for every tool; session total ${total} adds up; key never in output`);
const signedCount = () => hits.filter((h) => h.signed).length;
let n = signedCount(); payTo = "0x000000000000000000000000000000000000dEaD"; assert.ok((await call(c, "read_feed", { url: "https://example.com/feed" })).isError); assert.equal(signedCount(), n); payTo = PAYEE; ok("wrong payee: nothing signed");
override = "60000"; assert.ok((await call(c, "compare_gas_fees")).isError); assert.equal(signedCount(), n); override = null; ok("price above the per-call cap: nothing signed");
failPaid = 502; let r = await call(c, "read_feed", { url: "https://example.com/feed" }); assert.ok(r.isError); assert.equal(j(r).paid, false); assert.equal(j(r).status, 502); failPaid = 0; ok("unreadable feed: reported as not paid");
await c.close();
c = await start({ SOLPULSE_EVM_PRIVATE_KEY: key, SOLPULSE_SESSION_BUDGET_USDC: "0.003" });
assert.ok(!(await call(c, "inspect_domain", { domain: "example.com" })).isError); n = signedCount(); r = await call(c, "inspect_domain", { domain: "example.com" }); assert.ok(r.isError); assert.match(r.content[0].text, /session budget reached/); assert.equal(signedCount(), n); ok("session budget stops the next payment");
await c.close(); srv.close(); console.log(`ALL ${pass} PASSED`);
