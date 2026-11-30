import { corsPreflight, oauthConfig, register } from "@/lib/oauth.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const cfg = oauthConfig();
  if (!cfg) return new Response("Not found", { status: 404 });
  return register(req, cfg);
}

export const OPTIONS = corsPreflight;
