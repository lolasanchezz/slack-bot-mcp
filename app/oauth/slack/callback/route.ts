import { oauthConfig, slackCallback } from "@/lib/oauth.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const cfg = oauthConfig();
  if (!cfg) return new Response("Not found", { status: 404 });
  return slackCallback(req, cfg);
}
