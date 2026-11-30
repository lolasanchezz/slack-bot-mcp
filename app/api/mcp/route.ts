// The plain URL: https://<your-app>.vercel.app/api/mcp
// Two ways in:
//   1. "Sign in with Slack" (when OAuth is set up): Claude walks each person
//      through Slack's sign-in, and requests run as that person's own Slack.
//   2. Authorization: Bearer <MCP_SECRET>: runs as SLACK_USER_TOKEN, the owner's Slack.
import { bearerFrom, checkSecret } from "@/lib/auth";
import { runAs } from "@/lib/context.ts";
import { mcpHandler } from "@/lib/handler";
import { oauthConfig, slackTokenFromAccess, wwwAuthenticate } from "@/lib/oauth.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(req: Request): Promise<Response> {
  const bearer = bearerFrom(req.headers.get("authorization"));
  const secret = checkSecret(bearer);
  const cfg = oauthConfig();

  if (secret.ok) {
    return runAs({ slackToken: process.env.SLACK_USER_TOKEN ?? "", mode: "secret" }, () => mcpHandler(req));
  }

  if (cfg) {
    const userToken = slackTokenFromAccess(cfg, bearer);
    if (userToken) return runAs({ slackToken: userToken, mode: "oauth" }, () => mcpHandler(req));
    return new Response("Unauthorized", {
      status: 401,
      headers: { "www-authenticate": wwwAuthenticate(req, cfg), "access-control-expose-headers": "www-authenticate" },
    });
  }

  if (secret.reason === "not_configured" || secret.reason === "too_short") {
    return new Response(
      "Server not configured: set MCP_SECRET (32+ characters), or SLACK_CLIENT_ID, SLACK_CLIENT_SECRET and OAUTH_ENCRYPTION_KEY for Sign in with Slack.",
      { status: 500 },
    );
  }
  return new Response("Unauthorized", { status: 401 });
}

export { handle as GET, handle as POST, handle as DELETE };
