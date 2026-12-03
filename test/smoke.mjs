// Smoke test: starts index.mjs over stdio with the given env and calls tools.
// Usage: node test/smoke.mjs <scenario>   (env passed through from the shell)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const calls = JSON.parse(process.argv[2] || "[]");
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL("../index.mjs", import.meta.url))],
  env: { ...process.env },
  stderr: "inherit",
});
const client = new Client({ name: "smoke", version: "0" });
await client.connect(transport);
const { tools } = await client.listTools();
console.log("tools:", tools.map((t) => t.name).join(", "));
for (const [name, args] of calls) {
  const r = await client.callTool({ name, arguments: args || {} });
  const text = r.content?.[0]?.text || "";
  let summary;
  try {
    const j = JSON.parse(text);
    summary = j.data
      ? { ok: true, keys: Object.keys(j.data).slice(0, 8), payment: j.payment }
      : j.mcp
        ? { mcp: j.mcp, discovery_keys: Object.keys(j.discovery || {}).slice(0, 6) }
        : j;
  } catch {
    summary = text.slice(0, 300);
  }
  console.log(`${name} ${JSON.stringify(args || {})} -> isError=${Boolean(r.isError)} ${JSON.stringify(summary).slice(0, 600)}`);
}
await client.close();
