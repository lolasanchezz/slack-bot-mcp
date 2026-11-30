// Starts the built Next.js server against the fake Slack and talks MCP to it.
// Run `npm run build` first.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { startMockSlack, calls, TOKEN } from "./mock-slack.ts";

const SLACK_PORT = 48711;
const APP_PORT = 48712;
const SECRET = "test-secret-0123456789-abcdefghijklmnop";
const BASE = `http://127.0.0.1:${APP_PORT}`;
let app: ChildProcess;
let slack: Awaited<ReturnType<typeof startMockSlack>>;

async function waitUp() {
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(`${BASE}/api/mcp`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error("server didn't start");
}

let id = 0;
async function rpc(url: string, method: string, params: unknown = {}, headers: Record<string, string> = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
  });
  const text = await res.text();
  if (res.status !== 200) return { status: res.status, text };
  const ct = res.headers.get("content-type") ?? "";
  const json = ct.includes("event-stream")
    ? JSON.parse(text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).join(""))
    : JSON.parse(text);
  return { status: 200, json };
}

const secretUrl = `${BASE}/api/mcp/${SECRET}`;
const init = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } };

async function call(name: string, args: Record<string, unknown>) {
  const r = await rpc(secretUrl, "tools/call", { name, arguments: args });
  assert.equal(r.status, 200, r.text);
  const result = r.json.result;
  return { isError: !!result.isError, text: result.content[0].text as string };
}

before(async () => {
  slack = await startMockSlack(SLACK_PORT);
  app = spawn("npx", ["next", "start", "-p", String(APP_PORT), "-H", "127.0.0.1"], {
    env: { ...process.env, SLACK_USER_TOKEN: TOKEN, MCP_SECRET: SECRET, SLACK_API_BASE: `http://127.0.0.1:${SLACK_PORT}/api`, NEXT_TELEMETRY_DISABLED: "1" },
    stdio: "ignore",
    detached: true, // own process group, so the whole server tree stops afterwards
  });
  await waitUp();
});

after(() => {
  if (app?.pid) {
    try {
      process.kill(-app.pid, "SIGTERM");
    } catch {}
  }
  slack?.close();
});

test("wrong or missing secret is refused", async () => {
  assert.equal((await rpc(`${BASE}/api/mcp/wrong-secret`, "initialize", init)).status, 404);
  assert.equal((await rpc(`${BASE}/api/mcp`, "initialize", init)).status, 401);
  assert.equal((await rpc(`${BASE}/api/mcp`, "initialize", init, { authorization: "Bearer nope" })).status, 401);
});

test("initialize works with the secret URL and with a bearer header", async () => {
  const a = await rpc(secretUrl, "initialize", init);
  assert.equal(a.status, 200, a.text);
  assert.equal(a.json.result.serverInfo.name, "slack-readonly");
  const b = await rpc(`${BASE}/api/mcp`, "initialize", init, { authorization: `Bearer ${SECRET}` });
  assert.equal(b.status, 200, b.text);
});

test("tools/list shows only read-only tools", async () => {
  const r = await rpc(secretUrl, "tools/list");
  assert.equal(r.status, 200, r.text);
  const tools = r.json.result.tools as any[];
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    "slack_get_channel_info",
    "slack_get_user",
    "slack_list_conversations",
    "slack_read_channel",
    "slack_read_thread",
    "slack_search_messages",
    "slack_whoami",
  ]);
  for (const t of tools) assert.equal(t.annotations?.readOnlyHint, true, t.name);
});

test("whoami", async () => {
  const r = await call("slack_whoami", {});
  assert.ok(!r.isError, r.text);
  assert.equal(JSON.parse(r.text).user, "alex");
});

test("search resolves names and keeps permalinks", async () => {
  const r = await call("slack_search_messages", { query: "budget" });
  const d = JSON.parse(r.text);
  assert.equal(d.matches[0].user, "Sam");
  assert.equal(d.matches[0].channel, "#general");
  assert.match(d.matches[0].text, /@alex about budget/);
  assert.ok(d.matches[0].permalink);
});

test("list conversations pages through to find a DM by name", async () => {
  const r = await call("slack_list_conversations", { name_contains: "sam" });
  const d = JSON.parse(r.text);
  assert.deepEqual(d.conversations, [{ id: "D0300SAMX", name: "DM with Sam", type: "dm", dm_with_user_id: "U2" }]);
});

test("read channel by #name, with dates", async () => {
  const r = await call("slack_read_channel", { channel: "#general", oldest: "2026-11-29" });
  assert.ok(!r.isError, r.text);
  const d = JSON.parse(r.text);
  assert.equal(d.channel_id, "C0100GENL");
  assert.equal(d.messages[0].text, "@alex can you check the budget doc?");
  const hist = calls.filter((c) => c.method === "conversations.history").at(-1)!;
  assert.equal(hist.params.oldest, "1795910400.000000");
});

test("read thread", async () => {
  const d = JSON.parse((await call("slack_read_thread", { channel: "C0100GENL", ts: "1764500100.000200" })).text);
  assert.equal(d.messages.length, 2);
  assert.equal(d.messages[1].user, "alex");
});

test("channel info and user lookup", async () => {
  const info = JSON.parse((await call("slack_get_channel_info", { channel: "C0100GENL" })).text);
  assert.equal(info.topic, "Company-wide chat");
  const u = JSON.parse((await call("slack_get_user", { user_id: "U2" })).text);
  assert.equal(u.real_name, "Sam Example");
});

test("missing scope gives a clear error", async () => {
  const r = await call("slack_get_user", { email: "sam@example.com" });
  assert.ok(r.isError);
  assert.match(r.text, /users:read\.email/);
});

test("unknown channel name gives a helpful error", async () => {
  const r = await call("slack_read_channel", { channel: "#does-not-exist" });
  assert.ok(r.isError);
  assert.match(r.text, /Couldn't find/);
});

test("every Slack call used the token and only read methods", () => {
  assert.ok(calls.length > 0);
  const allowed = new Set(["auth.test", "search.messages", "users.conversations", "conversations.history", "conversations.replies", "conversations.info", "users.info", "users.lookupByEmail"]);
  for (const c of calls) {
    assert.equal(c.auth, `Bearer ${TOKEN}`);
    assert.ok(allowed.has(c.method), c.method);
  }
});
