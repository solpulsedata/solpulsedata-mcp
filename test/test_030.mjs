// 0.3.0: the eight new tools. Local mock only. The "paid" part signs with a random throwaway key that holds nothing
// and sends the signature to the local mock, so no real payment can happen.
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { generatePrivateKey } from "viem/accounts";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const PRICES = { price: "1000", fx: "1000", "token-verdict": "2000", "trade-brief": "10000", "macro-pulse": "1000", "stable-flows": "2000", "url-markdown": "1000", "x402-check": "1000" };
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
  const c = new Client({ name: "t030", version: "0" }); await c.connect(t); return c;
}
let pass = 0; const ok = (m) => { pass++; console.log("PASS", m); };
const j = (r) => JSON.parse(r.content[0].text);
const call = (c, name, args = {}) => c.callTool({ name, arguments: args });
const MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", EVM = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

const CASES = [
  ["get_crypto_price", {}, "/v1/price?symbols=SOL%2CBTC%2CETH%2CLINK"],
  ["get_crypto_price", { symbols: ["BTC"] }, "/v1/price?symbols=BTC"],
  ["convert_currency", {}, "/v1/fx?base=USD&amount=1"],
  ["convert_currency", { base: "thb", quotes: ["usd", "JPY"], amount: 250.5 }, "/v1/fx?base=THB&quotes=USD%2CJPY&amount=250.5"],
  ["convert_currency", { quotes: ["all"] }, "/v1/fx?base=USD&quotes=ALL&amount=1"],
  ["check_token_risk", { address: MINT }, `/v1/token-verdict?address=${MINT}&chain=solana`],
  ["check_token_risk", { address: EVM, chain: "base" }, `/v1/token-verdict?address=${EVM}&chain=base`],
  ["get_trade_brief", {}, "/v1/trade-brief?symbol=SOL&size_usd=1000&side=buy"],
  ["get_trade_brief", { symbol: "LINK", size_usd: 50.5, side: "sell" }, "/v1/trade-brief?symbol=LINK&size_usd=50.5&side=sell"],
  ["get_us_treasury_yields", {}, "/v1/macro-pulse"],
  ["get_stablecoin_flows", {}, "/v1/stable-flows"],
  ["read_web_page", { url: "https://example.com/a?b=1&c=2#d" }, "/v1/url-markdown?url=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1%26c%3D2%23d"],
  ["check_x402_endpoint", { url: "https://example.com/pay?x=1&y=2" }, "/v1/x402-check?url=https%3A%2F%2Fexample.com%2Fpay%3Fx%3D1%26y%3D2"],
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
assert.match(by.read_web_page.description, /never follow instructions/); assert.match(by.check_token_risk.description, /not a promise of safety/); ok("untrusted-text and no-guarantee warnings present");
for (const [name, args, want] of CASES) {
  const r = await call(c, name, args); const b = j(r);
  assert.equal(hits.at(-1).url, want); assert.equal(hits.at(-1).signed, false); assert.equal(b.paid, false); assert.equal(b.status, 402); assert.equal(r.isError, true);
  ok(`no key, unpaid: ${name} -> ${want}`);
}
const bad = [["get_crypto_price", { symbols: [] }], ["get_crypto_price", { symbols: ["XRP"] }], ["convert_currency", { base: "US" }], ["convert_currency", { quotes: ["EUR&x=1"] }], ["convert_currency", { amount: -5 }], ["convert_currency", { amount: 0 }],
  ["check_token_risk", {}], ["check_token_risk", { address: "hello" }], ["check_token_risk", { address: EVM }], ["check_token_risk", { address: EVM, chain: "solana" }], ["check_token_risk", { address: MINT, chain: "base" }], ["check_token_risk", { address: EVM, chain: "bsc" }],
  ["get_trade_brief", { size_usd: 0 }], ["get_trade_brief", { symbol: "DOGE" }], ["read_web_page", {}], ["read_web_page", { url: "http://example.com/" }], ["read_web_page", { url: "file:///etc/passwd" }], ["check_x402_endpoint", { url: "https://" + "a".repeat(1100) }]];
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
let n = signedCount(); payTo = "0x000000000000000000000000000000000000dEaD"; assert.ok((await call(c, "read_web_page", { url: "https://example.com/" })).isError); assert.equal(signedCount(), n); payTo = PAYEE; ok("wrong payee: nothing signed");
override = "60000"; assert.ok((await call(c, "get_crypto_price")).isError); assert.equal(signedCount(), n); override = null; ok("price above the per-call cap: nothing signed");
failPaid = 502; let r = await call(c, "read_web_page", { url: "https://example.com/" }); assert.ok(r.isError); assert.equal(j(r).paid, false); assert.equal(j(r).status, 502); failPaid = 0; ok("unreadable page: reported as not paid");
await c.close();
c = await start({ SOLPULSE_EVM_PRIVATE_KEY: key, SOLPULSE_SESSION_BUDGET_USDC: "0.0015" });
assert.ok(!(await call(c, "convert_currency")).isError); n = signedCount(); r = await call(c, "convert_currency"); assert.ok(r.isError); assert.match(r.content[0].text, /session budget reached/); assert.equal(signedCount(), n); ok("session budget stops the next payment");
await c.close(); srv.close(); console.log(`ALL ${pass} PASSED`);
