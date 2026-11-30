import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSecret, bearerFrom, secretFromPath } from "../lib/auth.ts";
import { toSlackTs, looksLikeConversationId, SlackClient } from "../lib/slack.ts";

const GOOD = "a".repeat(40);

test("secret must be configured and long", () => {
  assert.deepEqual(checkSecret("x", undefined), { ok: false, reason: "not_configured" });
  assert.deepEqual(checkSecret("short", "short"), { ok: false, reason: "too_short" });
});

test("secret compare", () => {
  assert.deepEqual(checkSecret(GOOD, GOOD), { ok: true });
  assert.deepEqual(checkSecret(GOOD + "b", GOOD), { ok: false, reason: "mismatch" });
  assert.deepEqual(checkSecret(null, GOOD), { ok: false, reason: "mismatch" });
});

test("bearer and path parsing", () => {
  assert.equal(bearerFrom("Bearer abc"), "abc");
  assert.equal(bearerFrom("Basic abc"), null);
  assert.equal(secretFromPath("/api/mcp/s3cr3t"), "s3cr3t");
  assert.equal(secretFromPath("/api/mcp"), null);
});

test("timestamps and ids", () => {
  assert.equal(toSlackTs("1764500000.000100"), "1764500000.000100");
  assert.equal(toSlackTs("2026-11-30T00:00:00Z"), "1795996800.000000");
  assert.throws(() => toSlackTs("not a date"));
  assert.ok(looksLikeConversationId("C0123ABCD"));
  assert.ok(!looksLikeConversationId("#general"));
});

test("client refuses any method that isn't on the read list", async () => {
  const c = new SlackClient("xoxp-x", "http://127.0.0.1:1");
  for (const m of ["chat.postMessage", "chat.delete", "reactions.add", "conversations.join", "files.upload"]) {
    await assert.rejects(() => c.call(m), /read-only/);
  }
});
