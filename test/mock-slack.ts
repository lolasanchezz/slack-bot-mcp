// A fake Slack Web API for tests. Records every call it gets.
import { createServer, type Server } from "node:http";

export const TOKEN = "xoxp-test-token";
/** A second person's token, handed out by the fake oauth.v2.access. */
export const TOKEN2 = "xoxp-second-person-token";
export const SLACK_CLIENT_ID = "111.222";
export const SLACK_CLIENT_SECRET = "fake-slack-client-secret";
export const GOOD_SLACK_CODE = "slack-code-ok";
/** Tokens the fake Slack treats as revoked. */
export const revoked = new Set<string>();
export const calls: { method: string; params: Record<string, string>; auth?: string }[] = [];

const users: Record<string, any> = {
  U1: { id: "U1", name: "alex", real_name: "Alex Test", profile: { display_name: "alex" }, tz: "America/New_York" },
  U2: { id: "U2", name: "sam", real_name: "Sam Example", profile: { display_name: "Sam" }, tz: "America/Los_Angeles" },
};

function respond(method: string, p: Record<string, string>, token: string): any {
  switch (method) {
    case "auth.test":
      return token === TOKEN2
        ? { ok: true, team: "Test Workspace", url: "https://example.slack.com/", user: "sam", user_id: "U2" }
        : { ok: true, team: "Test Workspace", url: "https://example.slack.com/", user: "alex", user_id: "U1" };
    case "search.messages":
      return {
        ok: true,
        messages: {
          total: 1,
          paging: { page: 1, pages: 1, total: 1 },
          matches: [
            {
              channel: { id: "C0100GENL", name: "general" },
              user: "U2",
              ts: "1764500000.000100",
              text: `hey <@U1> about ${p.query}`,
              permalink: "https://example.slack.com/archives/C0100GENL/p1764500000000100",
            },
          ],
        },
      };
    case "users.conversations":
      if (!p.cursor)
        return {
          ok: true,
          channels: [
            { id: "C0100GENL", name: "general", is_private: false },
            { id: "G0200TEAM", name: "team-private", is_private: true },
          ],
          response_metadata: { next_cursor: "page2" },
        };
      return { ok: true, channels: [{ id: "D0300SAMX", is_im: true, user: "U2" }], response_metadata: { next_cursor: "" } };
    case "conversations.history":
      return {
        ok: true,
        messages: [
          { ts: "1764500100.000200", user: "U2", text: "<@U1> can you check the budget doc?", reply_count: 2, thread_ts: "1764500100.000200" },
          { ts: "1764500000.000100", user: "U1", text: "morning!" },
        ],
        has_more: false,
      };
    case "conversations.replies":
      return {
        ok: true,
        messages: [
          { ts: p.ts, user: "U2", text: "parent", thread_ts: p.ts, reply_count: 1 },
          { ts: "1764500200.000300", user: "U1", text: "on it", thread_ts: p.ts },
        ],
      };
    case "conversations.info":
      return { ok: true, channel: { id: p.channel, name: "general", topic: { value: "Company-wide chat" }, purpose: { value: "planning" }, num_members: 42, created: 1700000000 } };
    case "users.info":
      return users[p.user] ? { ok: true, user: users[p.user] } : { ok: false, error: "user_not_found" };
    case "users.lookupByEmail":
      return { ok: false, error: "missing_scope", needed: "users:read.email" };
    default:
      return { ok: false, error: "unknown_method" };
  }
}

export function startMockSlack(port: number): Promise<Server> {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const method = (req.url ?? "").replace(/^\/api\//, "").replace(/^\//, "");
      const params = Object.fromEntries(new URLSearchParams(body));
      calls.push({ method, params, auth: req.headers.authorization });
      let json: any;
      if (method === "oauth.v2.access") {
        json =
          params.client_id === SLACK_CLIENT_ID && params.client_secret === SLACK_CLIENT_SECRET && params.code === GOOD_SLACK_CODE
            ? { ok: true, authed_user: { id: "U2", scope: "search:read", access_token: TOKEN2, token_type: "user" }, team: { id: "T1", name: "Test Workspace" } }
            : { ok: false, error: "invalid_code" };
      } else {
        const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
        json = (token === TOKEN || token === TOKEN2) && !revoked.has(token) ? respond(method, params, token) : { ok: false, error: "invalid_auth" };
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(json));
    });
  });
  return new Promise((r) => server.listen(port, "127.0.0.1", () => r(server)));
}
