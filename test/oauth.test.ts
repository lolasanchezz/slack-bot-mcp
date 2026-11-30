import { test } from "node:test";
import assert from "node:assert/strict";
import { seal, open } from "../lib/seal.ts";
import { isAllowedRedirect, oauthConfig } from "../lib/oauth.ts";

const KEY = "k".repeat(40);

test("sealed blobs round-trip, and check type, key, expiry and tampering", () => {
  const blob = seal(KEY, { typ: "access", tok: "xoxp-1", exp: Math.floor(Date.now() / 1000) + 60 });
  assert.equal(open(KEY, blob, "access")?.tok, "xoxp-1");
  assert.equal(open(KEY, blob, "refresh"), null);
  assert.equal(open("other".repeat(10), blob, "access"), null);
  const flipped = blob.slice(0, 20) + (blob[20] === "A" ? "B" : "A") + blob.slice(21);
  assert.equal(open(KEY, flipped, "access"), null);
  const old = seal(KEY, { typ: "access", tok: "x", exp: 1 });
  assert.equal(open(KEY, old, "access"), null);
  assert.ok(!blob.includes("xoxp"));
});

test("OAuth is off unless all three settings are there and the key is long", () => {
  assert.equal(oauthConfig({}), null);
  assert.equal(oauthConfig({ SLACK_CLIENT_ID: "a", SLACK_CLIENT_SECRET: "b", OAUTH_ENCRYPTION_KEY: "short" }), null);
  assert.ok(oauthConfig({ SLACK_CLIENT_ID: "a", SLACK_CLIENT_SECRET: "b", OAUTH_ENCRYPTION_KEY: KEY }));
});

test("redirect allowlist", () => {
  const cfg = oauthConfig({ SLACK_CLIENT_ID: "a", SLACK_CLIENT_SECRET: "b", OAUTH_ENCRYPTION_KEY: KEY, OAUTH_EXTRA_REDIRECT_URIS: "https://example.org/cb" })!;
  assert.ok(isAllowedRedirect("https://claude.ai/api/mcp/auth_callback", cfg));
  assert.ok(isAllowedRedirect("https://claude.com/api/mcp/auth_callback", cfg));
  assert.ok(isAllowedRedirect("http://localhost:3000/callback", cfg));
  assert.ok(isAllowedRedirect("http://127.0.0.1:9999/cb", cfg));
  assert.ok(isAllowedRedirect("https://example.org/cb", cfg));
  assert.ok(!isAllowedRedirect("https://claude.ai.evil.example/api/mcp/auth_callback", cfg));
  assert.ok(!isAllowedRedirect("https://evil.example/cb", cfg));
  assert.ok(!isAllowedRedirect("http://localhost.evil.example/cb", cfg));
  assert.ok(!isAllowedRedirect("not a url", cfg));
});
