// Free tools that run entirely on this machine: no network, no wallet, nothing logged or sent.
// repairJson, compareJson, checkAddress, nextCronRuns. Wrong input throws an Error with a plain message.
// MIT License.

import { createHash } from "node:crypto";
import { getAddress } from "viem";

export const MAX_TEXT = 200000;
const MAX_DEPTH = 200;

// ------------------------------------------------------------------ JSON repair
// Per repair: what it means, and whether it may have changed or guessed content (then it needs a second look).
const REPAIRS = {
  code_fence: ["Took the JSON out of a Markdown code block.", false],
  surrounding_text: ["Removed text before or after the JSON.", false],
  quotes: ["Replaced single, smart or backtick quotes with double quotes.", false],
  unquoted_key: ["Put quotes around a key.", false],
  trailing_comma: ["Removed an extra comma.", false],
  missing_comma: ["Added a missing comma.", false],
  missing_colon: ["Replaced or added the sign between a key and its value.", false],
  comment: ["Removed a comment.", false],
  literal: ["Changed True, False, None or undefined to true, false or null.", false],
  number_format: ["Rewrote a number in JSON form (hex, plus sign, underscores, bare decimal point).", false],
  control_character: ["Escaped a raw line break, tab or control character inside a string.", false],
  bad_escape: ["Fixed an escape sequence that JSON does not allow.", false],
  stray_backslash: ["Doubled a backslash that starts no valid escape, as in a Windows path. Others in the same text, such as \\n or \\t, may have been meant as plain backslashes too.", true],
  inner_quote: ["Escaped a quote inside a string. Where the string really ends is a best guess.", true],
  unquoted_text: ["Put quotes around bare text.", true],
  leading_zero: ["Kept a number with leading zeros as text, because JSON does not allow the zeros.", true],
  not_a_number: ["Changed NaN or Infinity to null. JSON has no such value.", true],
  missing_value: ["Used null where a key had no value.", true],
  bracket: ["Added, removed or matched up a closing bracket.", true],
  ellipsis: ["Removed \"...\": the text itself left something out here.", true],
  duplicate_key: ["The same key appears twice in one object. Most readers keep only the last one. Nothing was removed.", true],
  cut_off: ["The text ends too early. Open strings and brackets were closed; the last value may be incomplete and everything after it is missing.", true],
};
const CLOSERS = { '"': '"', "'": "'", "`": "`", "\u201c": '\u201d"', "\u201d": '\u201d"', "\u201e": '\u201c\u201d"', "\u2018": "\u2019'", "\u2019": "\u2019'" };
const WORDS = { true: "true", false: "false", null: "null", none: "null", undefined: "null", nil: "null" };
const Q = "\"'\u201c\u201d\u2018\u2019`";
const KEY_AHEAD = new RegExp(`\\s*(?:[${Q}][^${Q}\\n]{0,200}[${Q}]|[A-Za-z_$][\\w$-]{0,200})\\s*:`, "y");
const AFTER_COMMA = /\s*(?:[}\]]|$|\/[/*]|#|\.\.\.)/y;
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const BARE_KEY = /[^\s:=,{}[\]"'`]+/y;
const at = (re, s, i) => { re.lastIndex = i; return re.exec(s); };

class Cannot extends Error {}

function parseLoose(s, start) {
  let i = start, depth = 0, cut = false;
  const found = new Map(), stack = [];
  const note = (code, pos = i) => { const r = found.get(code); if (r) r.count++; else found.set(code, { count: 1, first_at: pos }); };
  const fail = (why) => { throw new Cannot(`${why} at character ${i + 1}`); };

  function space() {
    for (;;) {
      while (i < s.length && /[\s\uFEFF\u200B]/.test(s[i])) i++;
      if (s[i] === "#" || (s[i] === "/" && s[i + 1] === "/")) { note("comment"); while (i < s.length && s[i] !== "\n") i++; }
      else if (s[i] === "/" && s[i + 1] === "*") { note("comment"); const e = s.indexOf("*/", i + 2); i = e < 0 ? s.length : e + 2; }
      else return;
    }
  }
  function ends(p, role) { // is the quote just before p really the end of this string?
    let k = p; while (k < s.length && /\s/.test(s[k])) k++;
    if (k >= s.length) return true;
    const c = s[k];
    if (role === "key") return c === ":" || c === "=" || k > p || !/\w/.test(c); // a missing colon is likelier than a quote inside a key
    if (c === "}" || c === "]") return true;
    if (c === "/" && (s[k + 1] === "/" || s[k + 1] === "*")) return true;
    if (c === "#" && k > p) return true;
    if (role === "array") return c === "," || (k > p && (c === '"' || c === "{" || c === "["));
    if (c === ",") return Boolean(at(KEY_AHEAD, s, k + 1) || at(AFTER_COMMA, s, k + 1));
    return Boolean(at(KEY_AHEAD, s, p));
  }
  function string(role) {
    const close = CLOSERS[s[i]];
    if (s[i] !== '"') note("quotes");
    i++;
    let out = '"';
    for (;;) {
      if (i >= s.length) { cut = true; return out + '"'; }
      const c = s[i];
      if (c === "\\") {
        const n = s[i + 1];
        if (n === undefined) i++;
        else if (n === "u") {
          const h = s.slice(i + 2, i + 6);
          if (/^[0-9a-fA-F]{4}$/.test(h)) { out += "\\u" + h; i += 6; }
          else if (i + 6 > s.length) i = s.length;
          else { note("stray_backslash"); out += "\\\\u"; i += 2; }
        } else if (n === "x" && /^[0-9a-fA-F]{2}$/.test(s.slice(i + 2, i + 4))) { note("bad_escape"); out += "\\u00" + s.slice(i + 2, i + 4); i += 4; }
        else if ('"\\/bfnrt'.includes(n)) { out += c + n; i += 2; }
        else if (n === "'" || n === "`") { note("bad_escape"); out += n; i += 2; }
        else if (n === "\n") { note("bad_escape"); i += 2; }
        else { note("stray_backslash"); out += "\\\\"; i++; }
      } else if (close.includes(c) && ends(i + 1, role)) { i++; return out + '"'; }
      else {
        if (c === '"') { if (close === '"') note("inner_quote"); out += '\\"'; }
        else if (c < " ") { note("control_character"); out += JSON.stringify(c).slice(1, -1); }
        else out += c;
        i++;
      }
    }
  }
  const stop = (k) => k >= s.length || /[,}\]\s]/.test(s[k]) || (s[k] === "/" && (s[k + 1] === "/" || s[k + 1] === "*"));
  function endOfNumber(k, role) { // "2026 was good" is text, "2026 }" is a number
    if (!stop(k)) return false;
    while (k < s.length && /[^\S\n]/.test(s[k])) k++;
    return k >= s.length || /[,}\]\n"'{[#/]/.test(s[k]) || (role === "array" ? /[-\d]/.test(s[k]) : Boolean(at(KEY_AHEAD, s, k)));
  }
  function bare(role) { // a number, a word or unquoted text
    const from = i, m = at(NUMBER, s, i);
    if (m && endOfNumber(i + m[0].length, role)) { i += m[0].length; return m[0]; }
    let k = i;
    while (k < s.length && !/[,}\]\n]/.test(s[k]) && !(/\s/.test(s[k]) && (s[k + 1] === "#" || (s[k + 1] === "/" && /[/*]/.test(s[k + 2] || ""))))) k++;
    const t = s.slice(i, k).trim(), low = t.toLowerCase();
    if (!t) fail("a value was expected");
    i = k;
    if (Object.hasOwn(WORDS, low)) { if (t !== WORDS[low]) note("literal", from); return WORDS[low]; }
    if (/^[+-]?(nan|inf(inity)?)$/.test(low)) { note("not_a_number", from); return "null"; }
    if (k >= s.length) { // cut in the middle of a word or a number
      const w = low.length > 1 && Object.keys(WORDS).find((x) => x.startsWith(low));
      if (w) { note("literal", from); return WORDS[w]; }
      const p = /^-?(?:0|[1-9]\d*)(?:\.\d+)?/.exec(t);
      if (p && /^(?:\.|[eE][+-]?)$/.test(t.slice(p[0].length))) return p[0];
      if (t === "-") { note("missing_value", from); return "null"; }
    }
    const n = t.replace(/(?<=\d)_(?=\d)/g, "");
    if (/^[+-]?0[xX][0-9a-fA-F]+$/.test(n)) { note("number_format", from); return (n[0] === "-" ? "-" : "") + BigInt(n.replace(/^[+-]/, "")).toString(); }
    if (/^[+-]?0\d+$/.test(n)) { note("leading_zero", from); return JSON.stringify(t); }
    if (/^[+-]?(?:(?:0|[1-9]\d*)\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(n)) {
      note("number_format", from);
      return n.replace(/^\+/, "").replace(/^(-?)\./, "$10.").replace(/\.(?=$|[eE])/, "");
    }
    note("unquoted_text", from);
    return JSON.stringify(t);
  }
  function value(role) {
    if (s[i] === "{") return container("}", "]", "a", "o", member);
    if (s[i] === "[") return container("]", "}", "o", "a", () => value("array"));
    return Object.hasOwn(CLOSERS, s[i]) ? string(role) : bare(role);
  }
  function closing(own, other, otherKind) { // true when this container ends here
    if (s[i] === own) { i++; return true; }
    if (s[i] !== other) return false;
    note("bracket");
    if (stack.slice(0, -1).some((x) => x.kind === otherKind)) return true; // it closes a container further out
    i++; space();
    return closing(own, other, otherKind);
  }
  function container(own, other, otherKind, kind, item) {
    if (++depth > MAX_DEPTH) fail(`more than ${MAX_DEPTH} levels of nesting`);
    stack.push({ kind, keys: new Set() });
    const parts = []; let comma = true;
    i++;
    for (;;) {
      space();
      if (i >= s.length) { cut = true; break; }
      if (closing(own, other, otherKind)) break;
      if (i >= s.length) continue;
      if (s[i] === ",") { note("trailing_comma"); i++; comma = true; continue; }
      const dots = s.startsWith("...", i) ? 3 : s[i] === "\u2026" ? 1 : 0;
      if (dots) { note("ellipsis"); i += dots; space(); if (s[i] === ",") i++; comma = true; continue; }
      if (!comma) note("missing_comma");
      const p = item();
      if (p !== null) parts.push(p);
      space();
      comma = s[i] === ",";
      if (comma) { const c = i++; space(); if (s[i] === "}" || s[i] === "]") note("trailing_comma", c); }
    }
    depth--; stack.pop();
    return (kind === "o" ? "{" : "[") + parts.join(",") + own;
  }
  function member() { // one "key": value; null when the text ends inside the key
    const from = i; let key;
    if (Object.hasOwn(CLOSERS, s[i])) key = string("key");
    else {
      const m = at(BARE_KEY, s, i);
      if (!m) fail("a key was expected");
      i += m[0].length; key = JSON.stringify(m[0]);
    }
    space();
    if (i >= s.length) return null;
    if (key.length > 2 && from + key.length - 2 <= i && !Object.hasOwn(CLOSERS, s[from])) note("unquoted_key", from);
    if (s[i] === ":") i++;
    else if (s[i] === "=") { note("missing_colon"); i += s[i + 1] === ">" ? 2 : 1; }
    else if (/["'{[\d-]/.test(s[i])) note("missing_colon");
    else fail(`":" was expected after the key ${key.slice(0, 40)}`);
    space();
    let v;
    if (i >= s.length || /[,}\]]/.test(s[i])) { note("missing_value"); v = "null"; } else v = value("object");
    const name = JSON.parse(key), { keys } = stack.at(-1);
    if (keys.has(name)) note("duplicate_key", from);
    keys.add(name);
    return `${key}:${v}`;
  }
  const json = value("top");
  if (cut) note("cut_off", s.length - 1);
  return { json, start, end: i, found };
}

/** Turn almost-JSON into valid JSON. Number text is kept digit for digit. */
export function repairJson(text, indent = 0) {
  if (typeof text !== "string" || !text.trim()) throw new Error("text is empty");
  if (text.length > MAX_TEXT) throw new Error(`text is longer than ${MAX_TEXT} characters`);
  const clean = text.replace(/^\uFEFF/, "").trim();
  const done = (valid, json, repairs, extra = {}) => ({
    was_valid: valid, json: indent ? pretty(json, indent) : json, repairs, needs_review: repairs.some((r) => r.check),
    note: repairs.some((r) => r.check) ? "Some repairs are best guesses. Check the ones marked check: true against the source." : "No content was guessed.", ...extra,
  });
  let ok = true;
  try { JSON.parse(clean); } catch { ok = false; }
  if (ok) return done(true, clean, duplicateKeys(clean));
  let body = clean, shift = text.indexOf(clean[0]);
  const extra = [];
  const fence = /```[ \t]*(?:json[c5l]?|javascript|js|python)?[ \t]*\r?\n?([\s\S]*?)(?:```|$)/i.exec(clean);
  if (fence && /[{[]/.test(fence[1]) && !/[{[]/.test(clean.slice(0, fence.index))) { body = fence[1]; shift += fence.index + fence[0].indexOf(fence[1]); extra.push("code_fence"); }
  let best = null, others = 0, why = null, i = 0;
  const weight = (x) => (x.json.length <= 2 || (x.found.has("unquoted_text") && x.json.length < 40) ? 0 : x.end - x.start); // "[the docs]" in a sentence is not the JSON
  for (let tries = 0; tries < 60; tries++) {
    const next = body.slice(i).search(/[{[]/); if (next < 0) break;
    const open = i + next;
    try {
      const r = parseLoose(body, open);
      JSON.parse(r.json); // our own output must be valid, always
      if (best) others++;
      if (!best || weight(r) > weight(best)) best = r;
      i = Math.max(r.end, open + 1);
    } catch (e) { if (!(e instanceof Cannot) && !(e instanceof SyntaxError)) throw e; why ||= e.message; if (!best) break; i = open + 1; }
  }
  if (!best) throw new Error(why ? `this cannot be repaired without guessing: ${why}` : "no JSON object or array was found in the text");
  if (body.slice(0, best.start).trim() || body.slice(best.end).trim()) extra.push("surrounding_text");
  const list = [...extra.map((code) => ({ code, count: 1 })), ...[...best.found].map(([code, r]) => ({ code, count: r.count, first_at: r.first_at + shift + 1 }))]
    .map((r) => ({ ...r, meaning: REPAIRS[r.code][0], check: REPAIRS[r.code][1] }));
  return done(false, best.json, list, others ? { other_json_values_ignored: others } : {});
}

const TOKEN = /"[^"\\]*(?:\\[\s\S][^"\\]*)*"|-?\d[\d.eE+-]*|true|false|null|[{}[\],:]/g;

function duplicateKeys(valid) {
  const stack = []; let n = 0, prev = "";
  for (const [t] of valid.matchAll(TOKEN)) {
    if (t === "{") stack.push(new Set()); else if (t === "[") stack.push(null); else if (t === "}" || t === "]") stack.pop();
    else if (t === ":") { const k = JSON.parse(prev); if (stack.at(-1).has(k)) n++; stack.at(-1).add(k); }
    prev = t;
  }
  return n ? [{ code: "duplicate_key", count: n, meaning: REPAIRS.duplicate_key[0], check: true }] : [];
}

function pretty(json, n) {
  let out = "", d = 0; const t = [...json.matchAll(TOKEN)].map((m) => m[0]);
  const line = () => "\n" + " ".repeat(n * d);
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === "{" || c === "[") { if (t[i + 1] === "}" || t[i + 1] === "]") out += c + t[++i]; else { d++; out += c + line(); } }
    else if (c === "}" || c === "]") { d--; out += line() + c; }
    else out += c === "," ? "," + line() : c === ":" ? ": " : c;
  }
  return out;
}

// ------------------------------------------------------------------ JSON comparison
class Num { constructor(text) { this.text = text; } }

function exact(text, name) { // parse, but keep every number as text
  if (typeof text !== "string" || !text.trim()) throw new Error(`${name} is empty`);
  if (text.length > MAX_TEXT) throw new Error(`${name} is longer than ${MAX_TEXT} characters`);
  try { JSON.parse(text); } catch (e) { throw new Error(`${name} is not valid JSON. Use repair_json first. (${String(e.message).slice(0, 120)})`); }
  const nums = [];
  const tagged = text.replace(TOKEN, (t) => (/^[-\d]/.test(t) ? `{"\\u0000":${nums.push(t) - 1}}` : t));
  const walk = (v, d) => {
    if (d > MAX_DEPTH) throw new Error(`${name} has more than ${MAX_DEPTH} levels of nesting`);
    if (Array.isArray(v)) return v.map((x) => walk(x, d + 1));
    if (v === null || typeof v !== "object") return v;
    const k = Object.keys(v);
    if (k.length === 1 && k[0] === "\0" && typeof v["\0"] === "number") return new Num(nums[v["\0"]]);
    return new Map(k.map((x) => [x, walk(v[x], d + 1)]));
  };
  return walk(JSON.parse(tagged), 0);
}

function canonicalNumber(t) { // 1, 1.0 and 10e-1 are the same number; no rounding, any size
  const [, sign, a, b = "", e = "0"] = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(t);
  const digits = (a + b).replace(/^0+/, ""), short = digits.replace(/0+$/, "");
  return short ? `${sign}${short}e${BigInt(e) - BigInt(b.length) + BigInt(digits.length - short.length)}` : "0";
}

const kind = (v) => (v === null ? "null" : v instanceof Num ? "number" : v instanceof Map ? "object" : Array.isArray(v) ? "array" : typeof v);
function canon(v, memo) {
  if (v instanceof Num) return canonicalNumber(v.text);
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  let r = memo.get(v);
  if (r === undefined) {
    r = Array.isArray(v) ? `[${v.map((x) => canon(x, memo)).join()}]` : `{${[...v].map(([k, x]) => `${JSON.stringify(k)}:${canon(x, memo)}`).sort().join()}}`;
    if (r.length > 80) r = "#" + createHash("sha256").update(r).digest("hex");
    memo.set(v, r);
  }
  return r;
}
const write = (x) => (x instanceof Num ? x.text : Array.isArray(x) ? `[${x.map(write).join(",")}]` : x instanceof Map ? `{${[...x].map(([k, y]) => `${JSON.stringify(k)}:${write(y)}`).join(",")}}` : JSON.stringify(x));
const show = (v) => { const t = write(v); return t.length > 400 ? `${t.slice(0, 400)}... (${t.length} characters)` : t; };

/** Structural differences with JSON Pointer paths. Key order and number spelling do not matter; array order does. */
export function compareJson(before, after, { arrayKey = null, limit = 100 } = {}) {
  const a = exact(before, "before"), b = exact(after, "after"), memo = new Map();
  const list = [], counts = { added: 0, removed: 0, changed: 0, type_changed: 0 };
  const add = (change, path, x, y, from) => {
    counts[change]++;
    if (list.length < limit) list.push({ change, path, ...(from !== undefined && from !== path ? { path_before: from } : {}), ...(x === undefined ? {} : { before: show(x) }), ...(y === undefined ? {} : { after: show(y) }) });
  };
  const esc = (k) => k.replace(/~/g, "~0").replace(/\//g, "~1");
  function walk(x, y, p, q) { // p = path in before, q = path in after
    if (canon(x, memo) === canon(y, memo)) return;
    if (kind(x) !== kind(y)) add("type_changed", q, x, y, p);
    else if (x instanceof Map) {
      for (const [k, v] of x) { if (y.has(k)) walk(v, y.get(k), `${p}/${esc(k)}`, `${q}/${esc(k)}`); else add("removed", `${p}/${esc(k)}`, v); }
      for (const [k, v] of y) if (!x.has(k)) add("added", `${q}/${esc(k)}`, undefined, v);
    } else if (Array.isArray(x)) arrays(x, y, p, q);
    else add("changed", q, x, y, p);
  }
  function ids(l) { // id -> position, or null when the key is missing, not simple or not unique
    const m = new Map();
    for (const [i, v] of l.entries()) {
      const id = v instanceof Map ? v.get(arrayKey) : undefined;
      if (id === undefined || ["object", "array", "null"].includes(kind(id)) || m.has(canon(id, memo))) return null;
      m.set(canon(id, memo), i);
    }
    return m;
  }
  function arrays(x, y, p, q) {
    const X = arrayKey && ids(x), Y = arrayKey && ids(y);
    if (X && Y) {
      for (const [id, i] of X) { if (Y.has(id)) walk(x[i], y[Y.get(id)], `${p}/${i}`, `${q}/${Y.get(id)}`); else add("removed", `${p}/${i}`, x[i]); }
      for (const [id, j] of Y) if (!X.has(id)) add("added", `${q}/${j}`, undefined, y[j]);
      return;
    }
    const A = x.map((v) => canon(v, memo)), B = y.map((v) => canon(v, memo));
    let s = 0, e = A.length, f = B.length;
    while (s < e && s < f && A[s] === B[s]) s++;
    while (e > s && f > s && A[e - 1] === B[f - 1]) { e--; f--; }
    const n = e - s, m = f - s, keep = [];
    if (n * m <= 250000) { // longest common subsequence, so one inserted item is one difference
      const t = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i][j] = A[s + i] === B[s + j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
      for (let i = 0, j = 0; i < n && j < m;) { if (A[s + i] === B[s + j]) keep.push([s + i++, s + j++]); else if (t[i + 1][j] >= t[i][j + 1]) i++; else j++; }
    }
    let i = s, j = s;
    for (const [u, v] of [...keep, [e, f]]) {
      for (; i < u && j < v; i++, j++) walk(x[i], y[j], `${p}/${i}`, `${q}/${j}`);
      for (; i < u; i++) add("removed", `${p}/${i}`, x[i]);
      for (; j < v; j++) add("added", `${q}/${j}`, undefined, y[j]);
      i = u + 1; j = v + 1;
    }
  }
  walk(a, b, "", "");
  const total = Object.values(counts).reduce((x, y) => x + y, 0);
  return { equal: total === 0, total_differences: total, counts, differences: list, ...(total > list.length ? { shown: list.length } : {}),
    rules: "Paths are JSON Pointers into the new document (into the old one for removed items). Key order and number spelling (1 = 1.0) are ignored; array order counts. before and after are JSON text." };
}

// ------------------------------------------------------------------ addresses
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const sha = (b) => createHash("sha256").update(b).digest();
function unb58(t) {
  let n = 0n;
  for (const c of t) { const v = B58.indexOf(c); if (v < 0) return null; n = n * 58n + BigInt(v); }
  const h = n ? n.toString(16) : "";
  return Buffer.concat([Buffer.alloc(/^1*/.exec(t)[0].length), Buffer.from(h.length % 2 ? "0" + h : h, "hex")]);
}
const P = 2n ** 255n - 19n;
const mod = (a) => ((a % P) + P) % P;
function pow(b, e) { let r = 1n; b = mod(b); while (e) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; e >>= 1n; } return r; }
const D = mod(-121665n * pow(121666n, P - 2n));
/** Can these 32 bytes be an ed25519 public key? Solana program-derived addresses cannot. */
export function onCurve(bytes) {
  const y = BigInt("0x" + Buffer.from(bytes).reverse().toString("hex")) & (2n ** 255n - 1n), yy = mod(y * y);
  const x2 = mod((yy - 1n) * pow(D * yy + 1n, P - 2n));
  return x2 === 0n || pow(x2, (P - 1n) / 2n) === 1n;
}
const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l", GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
function segwit(a) { // BIP-173 and BIP-350
  if (a !== a.toLowerCase() && a !== a.toUpperCase()) return { problem: "mixes upper and lower case" };
  a = a.toLowerCase();
  const cut = a.lastIndexOf("1"), hrp = a.slice(0, cut), data = [...a.slice(cut + 1)].map((c) => CHARSET.indexOf(c)), codes = [...hrp].map((c) => c.charCodeAt(0));
  if (data.includes(-1)) return { problem: "contains a character that Bitcoin addresses never use" };
  if (data.length < 8 || a.length > 90) return { problem: "has the wrong length" };
  let chk = 1;
  for (const v of [...codes.map((c) => c >> 5), 0, ...codes.map((c) => c & 31), ...data]) {
    const top = chk >>> 25; chk = ((chk & 0x1ffffff) << 5) ^ v;
    GEN.forEach((g, i) => { if ((top >> i) & 1) chk ^= g; });
  }
  const ver = data[0];
  if (chk !== (ver === 0 ? 1 : 0x2bc830a3)) return { problem: "has a wrong checksum: one or more characters are mistyped" };
  let acc = 0, bits = 0; const prog = [];
  for (const v of data.slice(1, -6)) { acc = ((acc << 5) | v) & 0xfff; bits += 5; if (bits >= 8) { bits -= 8; prog.push((acc >> bits) & 255); } }
  if (bits >= 5 || acc & ((1 << bits) - 1) || ver > 16 || prog.length < 2 || prog.length > 40 || (ver === 0 && ![20, 32].includes(prog.length))) return { problem: "has the wrong length" };
  return { hrp, type: ver === 0 ? (prog.length === 20 ? "SegWit (P2WPKH)" : "SegWit script (P2WSH)") : ver === 1 && prog.length === 32 ? "Taproot (P2TR)" : `SegWit version ${ver}` };
}
// Official issuer and program addresses. Tokens sent to one of these are usually lost.
const KNOWN = {
  "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": "the USDC token contract on Base", "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": "the USDC token contract on Ethereum",
  "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359": "the USDC token contract on Polygon", "0xaf88d065e77c8cc2239327c5edb3a432268e5831": "the USDC token contract on Arbitrum",
  "0xdac17f958d2ee523a2206206994597c13d831ec7": "the USDT token contract on Ethereum", "0x4200000000000000000000000000000000000006": "the WETH token contract on Base",
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "the USDC mint on Solana", Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "the USDT mint on Solana",
  So11111111111111111111111111111111111111112: "the wrapped SOL mint", TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: "Solana's Token program",
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: "Solana's Token-2022 program", ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: "Solana's Associated Token Account program",
};
const DEAD = new Set(["0x" + "0".repeat(40), "0x000000000000000000000000000000000000dead", "11111111111111111111111111111111", "1nc1nerator11111111111111111111111111111111"]);
const EVM = "EVM (Ethereum, Base, Arbitrum, Polygon and others)";
const VERSIONS = { 0: ["Bitcoin", "legacy (P2PKH)"], 5: ["Bitcoin", "script (P2SH)"], 65: ["Tron", "wallet or contract"], 111: ["Bitcoin test network", "legacy"], 196: ["Bitcoin test network", "script"], 48: ["Litecoin", "legacy"], 30: ["Dogecoin", "legacy"] };
const HIDDEN = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

function identify(raw, what) {
  if (typeof raw !== "string" || !raw.trim()) throw new Error(`${what} is empty`);
  if (raw.length > 300) throw new Error(`${what} is too long for an address`);
  const a = raw.replace(HIDDEN, "").trim(), w = []; let stop = false;
  const trap = (t) => { w.push(t); stop = true; };
  const no = (problem, network = null) => ({ valid: false, network, problem, warnings: w, stop: true });
  const yes = (r) => ({ valid: true, ...r, warnings: w, stop });
  const testnet = () => trap("This is a Bitcoin TEST network address. Real bitcoin must not be sent to it.");
  const known = (k) => trap(`This is ${KNOWN[k]}. Tokens sent to it are usually lost.`);
  const dead = () => trap("Nobody controls this address. Anything sent here is lost.");
  if (a.length !== raw.trim().length) trap("The text contained invisible characters. They were removed here; copy the address again from its source.");
  if (/[^\x21-\x7e]/.test(a)) return no("contains a space or a character that only looks like a normal letter or digit");
  if (/^(0x)?[0-9a-fA-F]{64}$/.test(a) || (a.length >= 80 && unb58(a)?.length === 64)) return no("is not an address. It has the size of a transaction id or a PRIVATE KEY. If it is a key, treat it as exposed and do not paste it anywhere else");
  if (/^0x/i.test(a)) {
    const h = a.slice(2);
    if (!/^[0-9a-fA-F]*$/.test(h)) return no("contains a character that is not a hex digit", EVM);
    if (h.length !== 40) return no(`has ${h.length} hex digits after 0x; an address has exactly 40`, EVM);
    const low = "0x" + h.toLowerCase(), full = getAddress(low), plain = h === h.toLowerCase() || h === h.toUpperCase(), letters = /[a-fA-F]/.test(h);
    if (!plain && "0x" + h !== full) return no("has a wrong checksum (the pattern of capital letters): one or more characters are mistyped", EVM);
    if (DEAD.has(low)) dead(); else if (BigInt(low) < 0x10000n) trap("This is a reserved system address, not a wallet.");
    if (KNOWN[low]) known(low);
    const unchecked = plain && "0x" + h !== full && letters;
    if (unchecked) w.push("No checksum in this spelling, so a mistyped character would not show. Compare it with the source.");
    return yes({ network: EVM, type: "wallet or contract (the text alone cannot tell)", normalized: full, checksum: unchecked ? "absent" : "valid", compare: low.slice(2) });
  }
  if (/^(bc|tb|bcrt)1/i.test(a)) {
    const r = segwit(a); if (r.problem) return no(r.problem, "Bitcoin");
    if (r.hrp !== "bc") testnet();
    return yes({ network: r.hrp === "bc" ? "Bitcoin" : "Bitcoin test network", type: r.type, normalized: a.toLowerCase(), checksum: "valid", compare: a.toLowerCase().slice(r.hrp.length + 2) });
  }
  const b = a.length <= 50 ? unb58(a) : null;
  if (b && b.length === 25) {
    if (!sha(sha(b.subarray(0, 21))).subarray(0, 4).equals(b.subarray(21))) return no("has a wrong checksum: one or more characters are mistyped", "Bitcoin, Tron or a similar network");
    const t = VERSIONS[b[0]];
    if (!t) return no("has a valid checksum but belongs to a network this tool does not know");
    if (t[0] === "Bitcoin test network") testnet();
    return yes({ network: t[0], type: t[1], normalized: a, checksum: "valid", compare: a.slice(1) });
  }
  if (b && b.length === 32) {
    const wallet = onCurve(b);
    if (DEAD.has(a)) dead();
    else if (KNOWN[a]) known(a);
    else if (!wallet) trap("No private key can exist for this address: it belongs to a program (a token account, a pool or a smart wallet, for example). Do not treat it as an ordinary wallet.");
    w.push("Solana addresses have no checksum, so a mistyped character can still look valid. Compare it with the source.");
    return yes({ network: "Solana", type: wallet ? "can be a wallet (a key can exist for it)" : "program-derived address", normalized: a, checksum: "none in this format", compare: a });
  }
  if (b && b.length >= 29 && b.length <= 35) return no(`decodes to ${b.length} bytes; a Solana address has 32`, "Solana");
  if (/^[0-9a-fA-F]{40}$/.test(a)) return no("looks like an EVM address without its 0x prefix", EVM);
  return no("is not a format this tool knows (EVM, Solana, Bitcoin, Tron, Litecoin, Dogecoin)");
}

/** Same rule as the paid /v1/preflight: same start and end, or only a few characters changed. */
export function lookalike(a, b, hex) {
  const x = a.toLowerCase(), y = b.toLowerCase(), n = Math.min(x.length, y.length);
  if (a === b) return false;
  let p = 0, q = 0;
  while (p < n && x[p] === y[p]) p++;
  while (q < n && x[x.length - 1 - q] === y[y.length - 1 - q]) q++;
  return (p >= 2 && q >= 2 && p + q >= (hex ? 6 : 4)) || (x.length === y.length && [...x].filter((c, i) => c !== y[i]).length <= 4);
}

/** Format, checksum, kind and traps of one address; optionally compared with the address you expect. */
export function checkAddress(address, expected = null) {
  const { compare: x, stop, ...r } = identify(address, "address");
  if (expected !== null) {
    const { compare: y, ...e } = identify(expected, "expected");
    r.comparison = !e.valid ? { result: "not_compared", meaning: `The expected address ${e.problem}.` }
      : !r.valid ? { result: "not_compared", meaning: "The address itself is not valid." }
      : r.network !== e.network ? { result: "different_network", meaning: `One address is for ${r.network}, the other for ${e.network}. Do not send.` }
      : r.normalized === e.normalized ? { result: "same", meaning: "Both are the same address." }
      : lookalike(x, y, r.network === EVM) ? { result: "lookalike", meaning: "These are DIFFERENT addresses that look alike. This is how address-poisoning scams work, and how a small typing error looks. Do not send." }
      : { result: "different", meaning: "These are different addresses." };
  }
  const bad = !r.valid || (r.comparison && r.comparison.result !== "same");
  return { verdict: bad ? "do_not_use" : stop ? "stop_and_check" : "format_ok", ...r, note: "Checks the text only, not the chain: it cannot tell who owns an address or whether it was ever used." };
}

// ------------------------------------------------------------------ cron
const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" "), DAYS = "sun mon tue wed thu fri sat".split(" ");
const ALIASES = { "@hourly": "0 * * * *", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@weekly": "0 0 * * 0", "@monthly": "0 0 1 * *", "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *" };
const FIELDS = [["minute", 0, 59], ["hour", 0, 23], ["day of month", 1, 31], ["month", 1, 12, MONTHS, 1], ["day of week", 0, 7, DAYS, 0]];
const DAY = 864e5;

function field(text, [name, lo, hi, names, base]) {
  const out = new Set(), week = name === "day of week", top = week ? 6 : hi;
  const num = (t) => {
    const k = names ? names.indexOf(t.toLowerCase()) : -1, v = k >= 0 ? k + base : /^\d{1,2}$/.test(t) ? Number(t) : NaN;
    if (!(v >= lo && v <= hi)) throw new Error(`${name}: "${t.slice(0, 20)}" is not a number from ${lo} to ${hi}${names ? ` or a name such as ${names[1]}` : ""}`);
    return v;
  };
  for (const part of text.split(",")) {
    if (/#|\d[LW]|^LW?$/i.test(part)) throw new Error(`${name}: L, W and # are extensions of some schedulers, not standard cron`);
    const [range, step, more] = part.split("/");
    if (more !== undefined || !range || (step !== undefined && !/^[1-9]\d{0,2}$/.test(step))) throw new Error(`${name}: "${part.slice(0, 30)}" is not valid`);
    let a = lo, b = top;
    if (range !== "*" && !(range === "?" && (week || name === "day of month"))) {
      const ends = range.split("-"); if (ends.length > 2) throw new Error(`${name}: "${part.slice(0, 30)}" is not valid`);
      a = num(ends[0]); b = ends.length === 2 ? num(ends[1]) : step !== undefined ? top : a;
      if (a > b) throw new Error(`${name}: the range ${range} runs backwards; write it as two ranges`);
    }
    for (let v = a; v <= b; v += Number(step || 1)) out.add(week ? v % 7 : v);
  }
  return out;
}

const formats = new Map();
function offsetMs(zone, ms) {
  let f = formats.get(zone);
  if (!f) { f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }); formats.set(zone, f); }
  const p = {}; for (const x of f.formatToParts(ms)) p[x.type] = Number(x.value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
const pad = (n) => String(n).padStart(2, "0");
function localIso(ms, off) {
  const m = Math.round(Math.abs(off) / 60000);
  return new Date(ms + off).toISOString().slice(0, 19) + (off < 0 ? "-" : "+") + pad(Math.floor(m / 60)) + ":" + pad(m % 60);
}

/** The next runs of a standard five-field cron expression in a time zone, with clock changes spelled out. */
export function nextCronRuns(expression, { timezone = "UTC", count = 5, after = null, now = Date.now() } = {}) {
  let e = String(expression || "").trim().replace(/\s+/g, " ");
  if (e.startsWith("@")) { const k = e.toLowerCase(); if (!Object.hasOwn(ALIASES, k)) throw new Error(`${e.slice(0, 20)} has no fixed time or is unknown; supported: ${Object.keys(ALIASES).join(", ")}`); e = ALIASES[k]; }
  const parts = e ? e.split(" ") : [];
  if (parts.length === 6 || parts.length === 7) throw new Error("this has a seconds or year field. Standard cron has five fields: minute hour day-of-month month day-of-week");
  if (parts.length !== 5) throw new Error(`${parts.length} fields found; cron needs five: minute hour day-of-month month day-of-week`);
  const [mi, ho, dom, mo, dow] = parts.map((t, i) => field(t, FIELDS[i]));
  try { offsetMs(timezone, 0); } catch { throw new Error(`"${String(timezone).slice(0, 60)}" is not a known time zone; use a name such as America/New_York`); }
  if (!Number.isInteger(count) || count < 1 || count > 50) throw new Error("count must be a whole number from 1 to 50");
  let from = now;
  if (after !== null) {
    if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2}))?$/.test(after) || Number.isNaN(Date.parse(after))) throw new Error("after must be a date (2026-12-31) or a time with Z or an offset (2026-12-31T08:00:00Z)");
    from = Date.parse(after);
  }
  if (from < Date.UTC(1971, 0) || from > Date.UTC(2200, 0)) throw new Error("after must be between 1971 and 2200");
  const star = (t) => t[0] === "*" || t[0] === "?", both = !star(parts[2]) && !star(parts[4]), everyHour = star(parts[1]);
  const runs = [], changes = [], day0 = Math.floor((from + offsetMs(timezone, from)) / DAY) * DAY - DAY;
  for (let n = 0; n < 3000 && runs.length < count; n++) {
    const day = day0 + n * DAY, d = new Date(day);
    if (!mo.has(d.getUTCMonth() + 1)) continue;
    const a = dom.has(d.getUTCDate()), b = dow.has(d.getUTCDay());
    if (both ? !(a || b) : !(a && b)) continue;
    const today = [], gaps = [], offs = [...new Set([offsetMs(timezone, day - DAY), offsetMs(timezone, day + 2 * DAY)])];
    for (const h of ho) for (const m of mi) {
      const wall = day + h * 36e5 + m * 6e4, text = new Date(wall).toISOString().slice(0, 16).replace("T", " ");
      const hits = offs.filter((o) => offsetMs(timezone, wall - o) === o).map((off) => ({ ms: wall - off, off })).sort((x, y) => x.ms - y.ms);
      if (!hits.length) { if (!everyHour) gaps.push([wall - Math.min(...offs), text]); }
      else if (hits.length === 2 && !everyHour) today.push({ ...hits[0], twice: text });
      else today.push(...hits);
    }
    today.sort((x, y) => x.ms - y.ms);
    for (const r of today) if (r.ms > from && runs.length < count) {
      runs.push({ utc: new Date(r.ms).toISOString().slice(0, 19) + "Z", local: localIso(r.ms, r.off), weekday: DAYS[new Date(r.ms + r.off).getUTCDay()].replace(/^./, (c) => c.toUpperCase()) });
      if (r.twice && changes.length < 10) changes.push(`${r.twice} happens twice that day because the clocks go back. The first one is listed; some schedulers run both.`);
    }
    const last = runs.length >= count ? Date.parse(runs.at(-1).utc) : Infinity;
    for (const [ms, text] of gaps) if (ms > from && ms <= last && changes.length < 10) changes.push(`${text} does not exist that day because the clocks go forward. Not listed; some schedulers skip this run, others run it right after the change.`);
  }
  const notes = [];
  if (both) notes.push("Day of month and day of week are both set, so the job runs when EITHER matches. That is standard cron behavior and a common surprise.");
  for (const [t, size, unit, wraps] of [[parts[0], 60, "minute", "hour"], [parts[1], 24, "hour", "day"]]) {
    const s = /^\*\/(\d+)$/.exec(t); if (s && size % Number(s[1])) notes.push(`${t} in the ${unit} field starts over every ${wraps}, so the steps are not evenly spaced.`);
  }
  if (!runs.length) notes.push("No run in the next 8 years. This day and month probably never occur together.");
  return { expression: e, timezone, after: new Date(from).toISOString().slice(0, 19) + "Z", runs, clock_changes: changes, notes };
}
