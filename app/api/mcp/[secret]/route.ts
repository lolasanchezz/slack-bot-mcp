// The URL you give Claude: https://<your-app>.vercel.app/api/mcp/<MCP_SECRET>
// Anyone without the exact secret gets a plain 404.
import { checkSecret, secretFromPath } from "@/lib/auth";
import { mcpHandler } from "@/lib/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(req: Request): Promise<Response> {
  const check = checkSecret(secretFromPath(new URL(req.url).pathname));
  if (!check.ok) {
    if (check.reason === "not_configured" || check.reason === "too_short") {
      return new Response("Server not configured: set MCP_SECRET to a random value of 32+ characters.", { status: 500 });
    }
    return new Response("Not found", { status: 404 });
  }
  return mcpHandler(req);
}

export { handle as GET, handle as POST, handle as DELETE };
