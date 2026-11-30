import { authorizationServerMetadata, corsPreflight, oauthConfig } from "@/lib/oauth.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: Request): Response {
  const cfg = oauthConfig();
  if (!cfg) return new Response("Not found", { status: 404 });
  return authorizationServerMetadata(req, cfg);
}

export const OPTIONS = corsPreflight;
