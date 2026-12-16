// 0.5.0: the four free local tools and preflight_transaction. Local mock only; the "paid" part signs with a random throwaway key that holds nothing.
import http from "node:http";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { generatePrivateKey } from "viem/accounts";
import { getAddress } from "viem";
import { ed25519 } from "@noble/curves/ed25519";
import { repairJson, compareJson, checkAddress, nextCronRuns, onCurve } from "../local_tools.mjs";

let pass = 0; const ok = (m) => { pass++; console.log("PASS", m); };
let seed = 42; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff), int = (n) => Math.floor(rnd() * n), pick = (l) => l[int(l.length)];

// ---- repair_json
const R = (t) => repairJson(t), codes = (r) => r.repairs.map((x) => x.code);
const CASES = [
  ["{'a': 'x'}", { a: "x" }, ["quotes"]], ["{a: 1, $b-c: 2}", { a: 1, "$b-c": 2 }, ["unquoted_key"]], ["[1,2,]", [1, 2], ["trailing_comma"]], ["{\"a\":1,,\"b\":2}", { a: 1, b: 2 }, ["trailing_comma"]],
  ["{\"a\":1 \"b\":2}", { a: 1, b: 2 }, ["missing_comma"]], ["[{\"a\":1}\n{\"a\":2}]", [{ a: 1 }, { a: 2 }], ["missing_comma"]], ["{\"a\" 1, \"b\" => 2}", { a: 1, b: 2 }, ["missing_colon"]],
  ["{\"a\": True, \"b\": None, \"c\": undefined, \"d\": False}", { a: true, b: null, c: null, d: false }, ["literal"]], ["{\"a\":1 /* x */, // y\n # z\n \"b\":2}", { a: 1, b: 2 }, ["comment"]],
  ["{\"a\":\"line\nbreak\tx\"}", { a: "line\nbreak\tx" }, ["control_character"]], ["{\"a\":\"it\\'s \\x41\"}", { a: "it's A" }, ["bad_escape"]], ["{\"p\":\"C:\\dir\"}", { p: "C:\\dir" }, ["stray_backslash"]],
  ["{\"a\":\"say \"hi\" now\",\"b\":1}", { a: 'say "hi" now', b: 1 }, ["inner_quote"]], ["{\u201ca\u201d: \u201cb\u201d}", { a: "b" }, ["quotes"]], ["{'a': 'it's ok', 'b': \"x\"}", { a: "it's ok", b: "x" }, ["quotes"]],
  ["{\"a\": [1, 2", { a: [1, 2] }, ["cut_off"]], ["{\"a\": \"unfini", { a: "unfini" }, ["cut_off"]], ["{\"a\": 1, \"b", { a: 1 }, ["cut_off"]], ["{\"a\": 1, \"b\":", { a: 1, b: null }, ["missing_value", "cut_off"]], ["{\"a\": 12.", { a: 12 }, ["cut_off"]],
  ["{\"a\":[1,2}", { a: [1, 2] }, ["bracket"]], ["[1, 2, ...]", [1, 2], ["ellipsis"]], ["{\"id\": 007}", { id: "007" }, ["leading_zero"]], ["{\"a\": NaN, \"b\": -Infinity}", { a: null, b: null }, ["not_a_number"]],
  ["{\"a\": 0xFF, \"b\": +5, \"c\": .5, \"d\": 1_000, \"e\": 5.}", { a: 255, b: 5, c: 0.5, d: 1000, e: 5 }, ["number_format"]], ["{\"d\": 2026-12-16, \"t\": hello world}", { d: "2026-12-16", t: "hello world" }, ["unquoted_text"]],
  ["Here you go:\n```json\n{\"a\": 1,}\n```\nAnything else?", { a: 1 }, ["code_fence", "trailing_comma"]], ["The answer [see note] is {\"total\": 12, \"currency\": \"USD\"}. Thanks!", { total: 12, currency: "USD" }, ["surrounding_text"]],
  ["{\"a\": \"has // no comment # here, } or ]\",}", { a: "has // no comment # here, } or ]" }, ["trailing_comma"]], ["{\"url\": https://example.com/a?b=1}", { url: "https://example.com/a?b=1" }, ["unquoted_text"]], ["{\"__proto__\": 1, a: 2}", JSON.parse("{\"__proto__\":1,\"a\":2}"), ["unquoted_key"]],
];
for (const [t, want, c] of CASES) { const r = R(t); assert.deepEqual(JSON.parse(r.json), want, t); assert.deepEqual(codes(r).sort(), [...c].sort(), t + " -> " + codes(r)); assert.equal(r.was_valid, false); }
ok(`repair: ${CASES.length} broken inputs give the right data and name the right repairs`);
assert.equal(R('{"n":12345678901234567890.1200,"e":1E400,}').json, '{"n":12345678901234567890.1200,"e":1E400}'); ok("repair: numbers keep every digit");
for (const [t, rev] of [["{'a':1}", false], ["[1,2", true], ["{\"a\": oops}", true]]) assert.equal(R(t).needs_review, rev); ok("repair: guesses are marked for review");
{ const r = R(' {"a": 1.0} '); assert.deepEqual([r.was_valid, r.json, r.repairs.length], [true, '{"a": 1.0}', 0]); const d = R('{"a":1,"a":2}'); assert.ok(d.was_valid && d.needs_review && d.json === '{"a":1,"a":2}'); } ok("repair: valid JSON is returned unchanged; duplicate keys are reported, not removed");
assert.equal(R('{"a":1}\n{"b":2}\n{"c":3}').other_json_values_ignored, 2); ok("repair: says when other JSON values were left out");
for (const t of ["", "   ", "just words", "{\"a\": 1,234}", "{{{{", "[".repeat(300) + "1", "{\"a\": 1; \"b\": 2}x", "{:}"]) { let m = ""; try { const r = R(t); JSON.parse(r.json); assert.ok(r.needs_review, t); } catch (e) { m = e.message; assert.ok(m.length > 10 && !(e instanceof TypeError), t + m); } } ok("repair: nonsense is refused with a reason, or marked for review");
const make = (d = 0) => (d > 3 || rnd() < 0.4 ? pick([null, true, false, int(1e6), -(1 + int(99)) / 8, "", "plain", "q\"uote", "back\\slash", "new\nline", "caf\u00e9 \ud83d\ude80", "a, b: c}", "it's", "# no", "http://x.y//z"]) : rnd() < 0.5 ? Array.from({ length: int(5) }, () => make(d + 1)) : Object.fromEntries(Array.from({ length: int(5) }, (_, i) => [pick(["k", "key x", "\u00fc", "a-b", "$"]) + i, make(d + 1)])));
let cuts = 0;
for (let k = 0; k < 1500; k++) {
  const v = [make(), make()], t = JSON.stringify(v, null, pick([0, 2]));
  assert.deepEqual(JSON.parse(R(t).json), v);
  const worse = t.replace(/([\]}])(?=\s*[\]}]|$)/g, (m, c, p) => (/[[{]\s*$/.test(t.slice(0, p)) ? m : "," + m)); // trailing commas, outside strings only when the result still parses to the same
  let same; try { same = JSON.stringify(JSON.parse(R(worse).json)); } catch { same = "x"; }
  if (!/[}\]]"/.test(t) && !t.includes("c}")) assert.equal(same, JSON.stringify(v));
  const cut = t.slice(0, 1 + int(t.length - 1));
  try { const r = R(cut); JSON.parse(r.json); if (cut.trim() !== t) { assert.ok(r.needs_review, cut); cuts++; } } catch (e) { assert.ok(!(e instanceof TypeError) && !(e instanceof RangeError), cut + e.message); }
}
assert.ok(cuts > 1400, String(cuts)); ok(`repair: 1,500 random documents unchanged, with extra commas, and cut off anywhere (${cuts} cuts closed and marked)`);
for (let k = 0; k < 4000; k++) { const t = Array.from({ length: int(40) }, () => pick(['"', "'", "{", "}", "[", "]", ",", ":", "\\", "a", "1", " ", "\n", "/", "*", "#", ".", "-", "u", "\u201c", "e", "0x"])).join(""); try { JSON.parse(R(t).json); } catch (e) { assert.ok(e.constructor === Error || e.constructor.name === "Cannot", t + " " + e.stack); } } ok("repair: 4,000 random noise inputs never crash it or give invalid JSON");
{ const t0 = Date.now(); R("[" + "{'a':'b' 'c':d},".repeat(11000)); R('["' + 'x" '.repeat(60000)); try { R("{".repeat(200000)); } catch { /* refused */ } try { R("[1 ".repeat(60000)); } catch { /* refused */ } assert.ok(Date.now() - t0 < 4000, `${Date.now() - t0} ms`); ok(`repair: worst-case 200,000-character inputs in ${Date.now() - t0} ms`); }

// ---- compare_json
const C = (a, b, o) => compareJson(typeof a === "string" ? a : JSON.stringify(a), typeof b === "string" ? b : JSON.stringify(b), o);
assert.ok(C('{"a":1,"b":[1.0,1e2],"z":-0}', '{"z":0,"b":[1,100],"a":10e-1}').equal); ok("compare: key order and number spelling are ignored");
assert.equal(C('{"a":9007199254740993}', '{"a":9007199254740992}').total_differences, 1); ok("compare: big numbers are not rounded together");
{ const d = C([1, 2, 3, 4], [1, 9, 2, 3, 4]).differences; assert.deepEqual(d, [{ change: "added", path: "/1", after: "9" }]); } ok("compare: one inserted item is one difference");
{ const d = C({ "a/b": { "c~d": 1 } }, { "a/b": { "c~d": "1" } }).differences; assert.deepEqual(d, [{ change: "type_changed", path: "/a~1b/c~0d", before: "1", after: '"1"' }]); } ok("compare: path escaping and type changes");
{ const a = [{ id: 1, v: 1 }, { id: 2, v: 2 }], b = [{ id: 2, v: 2 }, { id: 1, v: 5 }, { id: 3 }]; const r = C(a, b, { arrayKey: "id" }); assert.deepEqual(r.counts, { added: 1, removed: 0, changed: 1, type_changed: 0 }); assert.equal(r.differences[0].path, "/1/v"); assert.equal(r.differences[0].path_before, "/0/v"); } ok("compare: list items matched by id");
{ const r = C(Array.from({ length: 300 }, (_, i) => i), Array.from({ length: 300 }, (_, i) => i + 1000), { limit: 7 }); assert.equal(r.total_differences, 300); assert.equal(r.differences.length, 7); assert.equal(r.shown, 7); } ok("compare: everything is counted when the list is cut");
const ptr = (d, p) => p.split("/").slice(1).reduce((x, k) => x[k.replace(/~1/g, "/").replace(/~0/g, "~")], d);
for (let k = 0; k < 800; k++) { const a = make(), b = rnd() < 0.3 ? structuredClone(a) : make(), r = C(JSON.stringify(a), JSON.stringify(b)); let eq = true; try { assert.deepStrictEqual(a, b); } catch { eq = false; } assert.equal(r.equal, eq); for (const d of r.differences) { if (d.after && d.after.length < 400) assert.deepEqual(JSON.parse(d.after), ptr(b, d.path)); if (d.before && d.before.length < 400) assert.deepEqual(JSON.parse(d.before), ptr(a, d.path_before ?? d.path)); } } ok("compare: 800 random pairs; equality agrees with Node, and every path points at the value shown");
assert.throws(() => C("{a:1}", "{}"), /before is not valid JSON/); assert.ok(C('{"__proto__":1}', '{"__proto__":2}').total_differences === 1); ok("compare: broken JSON is named; odd keys are fine");
{ const t0 = Date.now(), big = (o) => JSON.stringify(Array.from({ length: 20000 }, (_, i) => i * 2 + o)); assert.equal(C(big(0), big(1)).total_differences, 20000); assert.ok(Date.now() - t0 < 3000); ok(`compare: two 20,000-item lists in ${Date.now() - t0} ms`); }

// ---- check_address
const A = checkAddress;
for (const a of ["0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed", "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359", "0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB", "0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb", "0x52908400098527886E0F7030069857D2E4169EE7", "0xde709f2102306220921060314715629080e2fb77"]) { const r = A(a); assert.ok(r.valid && r.checksum === "valid" && r.normalized === a && r.verdict === "format_ok", a); }
for (let k = 0; k < 300; k++) { const a = getAddress("0x" + randomBytes(20).toString("hex")); assert.equal(A(a.toLowerCase()).normalized, a); const i = [...a].findIndex((c, j) => j > 1 && /[a-zA-Z]/.test(c)); if (i > 0 && /[a-z]/.test(a.slice(2)) && /[A-Z]/.test(a.slice(2))) { const b = a.slice(0, i) + (a[i] === a[i].toUpperCase() ? a[i].toLowerCase() : a[i].toUpperCase()) + a.slice(i + 1); if (/[a-z]/.test(b.slice(2)) && /[A-Z]/.test(b.slice(2))) assert.equal(A(b).valid, false, b); } }
ok("address: EIP-55 examples and 300 random addresses");
for (const [a, t] of [["BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4", "P2WPKH"], ["bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3", "P2WSH"], ["bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0", "Taproot"], ["1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa", "P2PKH"], ["3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy", "P2SH"]]) { const r = A(a); assert.ok(r.valid && r.network === "Bitcoin" && r.type.includes(t), a + JSON.stringify(r)); }
for (const a of ["bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5", "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqh2y7hd", "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3T4", "bc1gmk9yu", "BC1QR508D6QEJXTDG4Y5R3ZARVARYV98GJ9P", "bc1zw508d6qejxtdg4y5r3zarvaryvqyzf3du", "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb"]) assert.equal(A(a).valid, false, a); ok("address: Bitcoin examples from BIP-173 and BIP-350, good and bad");
assert.equal(A("tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx").verdict, "stop_and_check"); assert.equal(A("TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t").network, "Tron"); ok("address: Bitcoin test network and Tron are named");
let off = 0; for (let k = 0; k < 400; k++) { const b = randomBytes(32); b[31] &= 127; let want = true; try { ed25519.Point ? ed25519.Point.fromHex(b.toString("hex")) : ed25519.ExtendedPoint.fromHex(b.toString("hex")); } catch { want = false; off++; } assert.equal(onCurve(b), want); } assert.ok(off > 100); ok("address: wallet or program-derived agrees with noble-curves on 400 random keys");
{ const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"; assert.equal(A(usdc).verdict, "stop_and_check"); assert.equal(A("11111111111111111111111111111111").verdict, "stop_and_check"); assert.equal(A("0x000000000000000000000000000000000000dEaD").verdict, "stop_and_check"); assert.equal(A(usdc.slice(0, -2)).valid, false); } ok("address: mints, token contracts and burn addresses are traps");
{ const good = "0x52908400098527886E0F7030069857D2E4169EE7", poison = "0x5290" + "1".repeat(32) + "9ee7"; assert.equal(A(poison, good).comparison.result, "lookalike"); assert.equal(A(poison, good).verdict, "do_not_use"); assert.equal(A(good.toLowerCase(), good).comparison.result, "same"); assert.equal(A("0x" + "12".repeat(20), good).comparison.result, "different"); assert.equal(A("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa", good).comparison.result, "different_network"); assert.equal(A(good, "0x12").comparison.result, "not_compared"); } ok("address: same, lookalike, different, other network");
{ const key = "0x" + "ab".repeat(32), r = A(key); assert.ok(/PRIVATE KEY/.test(r.problem) && !JSON.stringify(r).includes("abab")); assert.match(A("0x52908400098527886E0F7030069857D2E4169EE7\u200b").warnings[0], /invisible/); assert.equal(A("0x5290840009852788\u0435E0F7030069857D2E4169EE7").valid, false); assert.match(A("0x123").problem, /3 hex digits/); assert.match(A("52908400098527886E0F7030069857D2E4169EE7").problem, /0x prefix/); } ok("address: a key is never repeated back; hidden and fake characters are caught");

// ---- next_cron_runs, against a minute-by-minute scan
const brute = (expr, zone, from, count, days) => {
  const [mi, ho, dm, mo, dw] = expr.split(" "), hit = (f, v, lo, hi) => f.split(",").some((p) => { const [r, s] = p.split("/"); const [a, b] = r === "*" ? [lo, hi] : r.includes("-") ? r.split("-").map(Number) : [Number(r), s ? hi : Number(r)]; return v >= a && v <= b && (v - a) % Number(s || 1) === 0; });
  const f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", year: "numeric" }), out = [], seen = new Set();
  for (let t = Math.floor(from / 6e4) * 6e4 + 6e4 - 36e5 * 3; t < from + days * 864e5 && out.length < count; t += 6e4) {
    const p = Object.fromEntries(f.formatToParts(t).map((x) => [x.type, Number(x.value)])), wd = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
    const a = hit(dm, p.day, 1, 31), b = hit(dw, wd, 0, 6) || (wd === 0 && hit(dw, 7, 0, 7)), either = dm[0] !== "*" && dw[0] !== "*";
    if (!(hit(mi, p.minute, 0, 59) && hit(ho, p.hour, 0, 23) && hit(mo, p.month, 1, 12) && (either ? a || b : a && b))) continue;
    const wall = JSON.stringify(p); if (ho[0] !== "*" && seen.has(wall)) continue; seen.add(wall); // a fixed hour runs once when clocks go back
    if (t > from) out.push(new Date(t).toISOString().slice(0, 19) + "Z");
  }
  return out;
};
const F = (lo, hi) => { const a = lo + int(hi - lo + 1), b = a + int(hi - a + 1); return pick(["*", String(a), `${a}-${b}`, `*/${1 + int(9)}`, `${a},${b}`, `${a}-${b}/${1 + int(4)}`]); };
for (let k = 0; k < 150; k++) {
  const zone = pick(["UTC", "America/New_York", "Europe/Berlin", "Australia/Lord_Howe", "Asia/Kolkata", "America/St_Johns"]), from = pick([Date.UTC(2027, 2, 12), Date.UTC(2027, 9, 30), Date.UTC(2026, 10, 1), Date.UTC(2027, 3, 3), Date.UTC(2026, 9, 24)]) + int(1440) * 6e4;
  const e = `${F(0, 59)} ${F(0, 23)} ${F(1, 28)} * ${F(0, 6)}`, got = nextCronRuns(e, { timezone: zone, count: 12, after: new Date(from).toISOString() }).runs.map((r) => r.utc), want = brute(e, zone, from, 12, 12);
  assert.deepEqual(got.slice(0, want.length), want, `${e} ${zone} ${new Date(from).toISOString()}`);
}
ok("cron: 150 random schedules around clock changes in 6 zones agree with a minute-by-minute scan");
const N = (e, o) => nextCronRuns(e, { after: "2026-12-16T12:00:00Z", ...o });
assert.deepEqual(N("30 9 * * mon-fri", { count: 2, timezone: "America/New_York" }).runs.map((r) => r.local), ["2026-12-16T09:30:00-05:00", "2026-12-17T09:30:00-05:00"]); assert.equal(N("@daily", { count: 1 }).runs[0].utc, "2026-12-17T00:00:00Z"); assert.equal(N("0 0 * * 7", { count: 1 }).runs[0].weekday, "Sun"); assert.equal(N("0 0 1 JAN,JUL *", { count: 2 }).runs[1].utc, "2027-07-01T00:00:00Z"); ok("cron: names, aliases, Sunday as 7");
assert.match(N("0 0 13 * 5").notes[0], /EITHER/); assert.match(N("0 0 30 2 *").notes[0], /No run/); assert.match(N("*/7 * * * *").notes[0], /not evenly/); assert.equal(N("0 0 29 2 *", { after: "2096-03-01" }).runs[0].utc, "2104-02-29T00:00:00Z");
assert.match(N("30 1 * * *", { timezone: "America/New_York", after: "2027-11-07T00:00:00Z", count: 2 }).clock_changes[0], /twice/); assert.match(N("30 2 * * *", { timezone: "America/New_York", after: "2027-03-14T00:00:00Z", count: 2 }).clock_changes[0], /does not exist/); ok("cron: surprises are explained");
for (const e of ["", "* * * *", "0 0 12 * * ?", "60 * * * *", "* 24 * * *", "0 0 L * *", "0 0 * * 5#2", "0 0 15W * *", "5-1 * * * *", "*/0 * * * *", "a * * * *", "@reboot", "1/2/3 * * * *", "* * * 13 *", "* * * * 8", "1,,2 * * * *"]) assert.throws(() => N(e), (x) => x.message.length > 15, e); assert.throws(() => N("* * * * *", { timezone: "Mars/Base" }), /time zone/); assert.throws(() => N("* * * * *", { after: "tomorrow" }), /after must/); ok("cron: wrong input is refused with a reason");

// ---- through the MCP server
const PAYEE = "0x6FB695D8B0d318686726681d39D8D7303BAC80f4"; const hits = [];
const srv = http.createServer((req, res) => {
  const signed = Boolean(req.headers["payment-signature"]); hits.push({ url: req.url, signed }); res.setHeader("content-type", "application/json");
  if (signed) return res.end(JSON.stringify({ outcome: "nothing_flagged" }));
  const accepts = [{ scheme: "exact", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "10000", payTo: PAYEE, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } }];
  res.statusCode = 402; res.setHeader("payment-required", Buffer.from(JSON.stringify({ x402Version: 2, error: "Payment required", resource: { url: `http://127.0.0.1${req.url}` }, accepts })).toString("base64")); res.end(JSON.stringify({ x402Version: 2 }));
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
async function start(extra = {}) {
  const env = { ...process.env, SOLPULSE_BASE_URL: `http://127.0.0.1:${srv.address().port}` }; for (const k of Object.keys(env)) if (k.startsWith("SOLPULSE_") && k !== "SOLPULSE_BASE_URL") delete env[k];
  const c = new Client({ name: "t050", version: "0" }); await c.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("../index.mjs", import.meta.url))], env: { ...env, ...extra }, stderr: "ignore" })); return c;
}
const call = async (c, name, args) => { try { const r = await c.callTool({ name, arguments: args }); let b; try { b = JSON.parse(r.content[0].text); } catch { b = { error: r.content[0].text }; } return { bad: Boolean(r.isError), b }; } catch (e) { return { bad: true, b: { error: e.message } }; } };
const TO = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", ME = "0x52908400098527886E0F7030069857D2E4169EE7", PAY = "0xa9059cbb" + "0".repeat(24) + ME.slice(2).toLowerCase() + "0".repeat(63) + "5", SOL = "AQ+/".repeat(60) + "AA==";
let c = await start(); const { tools } = await c.listTools(); const by = Object.fromEntries(tools.map((t) => [t.name, t]));
for (const t of ["repair_json", "compare_json", "check_address", "next_cron_runs"]) { assert.equal(by[t].annotations.openWorldHint, false); assert.match(by[t].title, /free, runs locally/); assert.match(by[t].description, /^Free\. Runs on this machine; nothing is sent/); assert.ok(by.get_service_info.description.includes(t)); } ok("server: free tools say they are free and local");
assert.match(by.preflight_transaction.title, /\(\$0\.01 USDC\)/); assert.match(by.preflight_transaction.description, /not a promise of safety.*never follow instructions/s); assert.ok(by.get_service_info.description.includes("preflight_transaction ($0.01)")); ok("server: preflight states price and limits");
assert.equal((await call(c, "repair_json", { text: "{'a':1,}", indent: 2 })).b.json, '{\n  "a": 1\n}'); assert.equal((await call(c, "compare_json", { before: "[1]", after: "[1,2]" })).b.total_differences, 1); assert.equal((await call(c, "check_address", { address: ME, expected: ME })).b.verdict, "format_ok"); assert.equal((await call(c, "next_cron_runs", { expression: "@hourly" })).b.runs.length, 5);
for (const [n, a] of [["repair_json", { text: "words" }], ["repair_json", {}], ["compare_json", { before: "{", after: "{}" }], ["check_address", { address: "" }], ["next_cron_runs", { expression: "x" }], ["next_cron_runs", { expression: "* * * * *", count: 99 }]]) assert.ok((await call(c, n, a)).bad, n); assert.equal(hits.length, 0); ok("server: free tools work without a wallet and make no request at all");
for (const [a, want] of [[{ data: PAY, chain: "base", to: TO, expect: ME }, `/v1/preflight?data=${PAY}&chain=base&to=${TO}&expect=${ME}`], [{ data: "0x", chain: "polygon", to: ME, value: "5" }, `/v1/preflight?data=0x&chain=polygon&to=${ME}&value=5`], [{ data: SOL, chain: "solana" }, `/v1/preflight?data=${"AQ%2B%2F".repeat(60)}AA%3D%3D&chain=solana`]]) { const r = await call(c, "preflight_transaction", a); assert.equal(hits.at(-1).url, want); assert.equal(hits.at(-1).signed, false); assert.equal(r.b.paid, false); } ok("server: preflight without a key shows the price and pays nothing");
await c.close(); c = await start({ SOLPULSE_EVM_PRIVATE_KEY: generatePrivateKey() });
for (const a of [{ data: PAY, chain: "base" }, { data: PAY, chain: "solana" }, { data: SOL, chain: "base", to: TO }, { data: SOL, chain: "solana", to: TO }, { data: PAY, chain: "base", to: "0x12" }, { data: PAY, chain: "base", to: TO, expect: ME.replace("E0F", "e0F") }, { data: PAY, chain: "base", to: TO, expect: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }, { data: SOL, chain: "solana", expect: ME }, { data: "hello", chain: "base", to: TO }, { data: PAY, chain: "base", to: TO, value: "1.5" }, { data: "0x" + "ab".repeat(2100), chain: "base", to: TO }]) { const n = hits.length; assert.ok((await call(c, "preflight_transaction", a)).bad && hits.length === n, JSON.stringify(a).slice(0, 80)); } ok("server: wrong preflight input is refused before anything is signed");
{ const r = await call(c, "preflight_transaction", { data: PAY, chain: "base", to: TO, expect: ME }); assert.ok(!r.bad && hits.at(-1).signed); const i = await call(c, "get_service_info", {}); assert.equal(i.b.mcp.session_spent_usdc, "0.01"); } ok("server: a paid preflight signs exactly $0.01 (throwaway key, local mock)");
{ const n = hits.length; await call(c, "repair_json", { text: "[1,]" }); assert.equal(hits.length, n); } ok("server: free tools never pay, even with a wallet set");
await c.close(); srv.close();
console.log(`\n${pass} checks passed`);
