// Alternative URL for clients that can send a header:
//   https://<your-app>.vercel.app/api/mcp  with  Authorization: Bearer <MCP_SECRET>
import { bearerFrom, checkSecret } from "@/lib/auth";
import { mcpHandler } from "@/lib/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(req: Request): Promise<Response> {
  const check = checkSecret(bearerFrom(req.headers.get("authorization")));
  if (!check.ok) {
    if (check.reason === "not_configured" || check.reason === "too_short") {
      return new Response("Server not configured: set MCP_SECRET to a random value of 32+ characters.", { status: 500 });
    }
    return new Response("Unauthorized", { status: 401 });
  }
  return mcpHandler(req);
}

export { handle as GET, handle as POST, handle as DELETE };
