// 0.5.4 checks: LF-only shebang, automatic Idempotency-Key + x-idempotency-replayed, x-solpulsedata-policy header, free solpulse_policy & dipscan_proof tools (local mock, $0.00 spend).
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const indexUrl = new URL("../index.mjs", import.meta.url);
const rawBytes = fs.readFileSync(fileURLToPath(indexUrl));
assert.equal(rawBytes.includes(Buffer.from("\r\n")), false, "index.mjs must use LF-only line endings");
assert.ok(rawBytes.toString("utf8").startsWith("#!/usr/bin/env node\n"), "index.mjs must start with LF shebang");

const seen = [];
const srv = http.createServer((req, res) => {
  seen.push({ url: req.url, headers: req.headers });
  res.setHeader("content-type", "application/json");
  if (req.url.startsWith("/v1/policy")) {
    res.statusCode = 200;
    return res.end(JSON.stringify({ ok: true, idempotency: { supported: true, ttl_hours: 24 }, route: req.url }));
  }
  if (req.url.startsWith("/v1/dipscan/proof")) {
    res.statusCode = 200;
    return res.end(JSON.stringify({ ok: true, summary: { signals_emitted: 12, sample_free: true } }));
  }
  if (req.url.startsWith("/v1/price")) {
    if (req.headers["idempotency-key"]) {
      res.statusCode = 200;
      res.setHeader("x-idempotency-replayed", "true");
      return res.end(JSON.stringify({ symbol: "SOL", price_usd: 150 }));
    }
    res.statusCode = 402;
    res.setHeader("x-solpulsedata-policy", JSON.stringify({ price_usdc: 0.001, idempotency: true }));
    return res.end(JSON.stringify({ x402Version: 2, error: "Payment required" }));
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: "not found" }));
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${srv.address().port}`;

// 1. Unpaid mode: free policy & proof tools + x-solpulsedata-policy on unpaid 402
const envFree = { ...process.env, SOLPULSE_BASE_URL: base };
delete envFree.SOLPULSE_EVM_PRIVATE_KEY;
const cFree = new Client({ name: "t054-free", version: "0" });
await cFree.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(indexUrl)], env: envFree, stderr: "ignore" }));

const pol = await cFree.callTool({ name: "solpulse_policy", arguments: { route: "/v1/dipscan" } });
assert.ok(!pol.isError, "solpulse_policy should succeed");
const polBody = JSON.parse(pol.content[0].text);
assert.equal(polBody.ok, true);
assert.equal(polBody.policy.idempotency.supported, true);
assert.ok(seen.some((s) => s.url === "/v1/policy?route=%2Fv1%2Fdipscan"));

const prf = await cFree.callTool({ name: "dipscan_proof", arguments: {} });
assert.ok(!prf.isError, "dipscan_proof should succeed");
const prfBody = JSON.parse(prf.content[0].text);
assert.equal(prfBody.ok, true);
assert.equal(prfBody.proof.summary.sample_free, true);
assert.ok(seen.some((s) => s.url === "/v1/dipscan/proof"));

const unpaid = await cFree.callTool({ name: "get_crypto_price", arguments: { symbols: ["SOL"] } });
assert.equal(unpaid.isError, true);
const unpaidBody = JSON.parse(unpaid.content[0].text);
assert.equal(unpaidBody.paid, false);
assert.equal(unpaidBody.policy.price_usdc, 0.001);
await cFree.close();

// 2. Paid-enabled mode (throwaway local-only key against 127.0.0.1 mock; $0.00 spend)
const envPaid = { ...process.env, SOLPULSE_BASE_URL: base, SOLPULSE_EVM_PRIVATE_KEY: "0x" + "11".repeat(32) };
const cPaid = new Client({ name: "t054-paid", version: "0" });
await cPaid.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(indexUrl)], env: envPaid, stderr: "ignore" }));

const paidRes = await cPaid.callTool({ name: "get_crypto_price", arguments: { symbols: ["SOL"] } });
assert.ok(!paidRes.isError, "paid mock should succeed");
const paidBody = JSON.parse(paidRes.content[0].text);
assert.equal(paidBody.payment.idempotency_replayed, true);
const paidHit = seen.find((s) => s.url.startsWith("/v1/price") && s.headers["idempotency-key"]);
assert.ok(paidHit && paidHit.headers["idempotency-key"].length >= 32, "must send Idempotency-Key UUID header");
assert.equal(paidBody.payment.idempotency_key, paidHit.headers["idempotency-key"]);
await cPaid.close();

srv.close();
console.log("PASS test_054.mjs: LF-only, solpulse_policy, dipscan_proof, x-solpulsedata-policy, Idempotency-Key + replay verified (local mock, $0.00 spend)");
