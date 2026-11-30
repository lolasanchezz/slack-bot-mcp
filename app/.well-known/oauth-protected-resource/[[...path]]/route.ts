import { corsPreflight, oauthConfig, protectedResourceMetadata } from "@/lib/oauth.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: Request): Response {
  const cfg = oauthConfig();
  if (!cfg) return new Response("Not found", { status: 404 });
  return protectedResourceMetadata(req, cfg);
}

export const OPTIONS = corsPreflight;
