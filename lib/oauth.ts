/**
 * "Sign in with Slack" for Claude custom connectors.
 *
 * This server acts as a small OAuth 2.1 authorization server (with dynamic
 * client registration and PKCE, which is what Claude expects) and hands the
 * actual sign-in to Slack. After someone approves the app on Slack, their own
 * Slack user token is sealed into the access token Claude holds, so each
 * person only ever reads their own Slack. Nothing is stored on the server.
 *
 * Turned on only when SLACK_CLIENT_ID, SLACK_CLIENT_SECRET and
 * OAUTH_ENCRYPTION_KEY are all set.
 */
import { clientSecretFor, open, safeEqual, seal, sha256b64url } from "./seal.ts";

export const USER_SCOPES = [
  "search:read",
  "channels:read",
  "channels:history",
  "groups:read",
  "groups:history",
  "im:read",
  "im:history",
  "mpim:read",
  "mpim:history",
  "users:read",
  "users:read.email",
];

export const ACCESS_TTL_SECONDS = 60 * 60; // 1 hour
export const REFRESH_TTL_SECONDS = 90 * 24 * 60 * 60; // 90 days, renewed on each refresh
const CODE_TTL_SECONDS = 5 * 60;
const STATE_TTL_SECONDS = 10 * 60;
export const MIN_KEY_LENGTH = 32;

/** Claude's own OAuth callbacks. Loopback addresses (any port) are allowed too, for local MCP clients. */
const DEFAULT_REDIRECTS = ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"];

export type OAuthConfig = {
  slackClientId: string;
  slackClientSecret: string;
  key: string;
  slackOAuthBase: string;
  slackApiBase: string;
  extraRedirects: string[];
  publicBaseUrl?: string;
};

export function oauthConfig(env: Record<string, string | undefined> = process.env): OAuthConfig | null {
  const { SLACK_CLIENT_ID, SLACK_CLIENT_SECRET, OAUTH_ENCRYPTION_KEY } = env;
  if (!SLACK_CLIENT_ID || !SLACK_CLIENT_SECRET || !OAUTH_ENCRYPTION_KEY) return null;
  if (OAUTH_ENCRYPTION_KEY.length < MIN_KEY_LENGTH) return null;
  return {
    slackClientId: SLACK_CLIENT_ID,
    slackClientSecret: SLACK_CLIENT_SECRET,
    key: OAUTH_ENCRYPTION_KEY,
    slackOAuthBase: (env.SLACK_OAUTH_BASE || "https://slack.com").replace(/\/$/, ""),
    slackApiBase: (env.SLACK_API_BASE || "https://slack.com/api").replace(/\/$/, ""),
    extraRedirects: (env.OAUTH_EXTRA_REDIRECT_URIS || "").split(",").map((s) => s.trim()).filter(Boolean),
    publicBaseUrl: env.PUBLIC_BASE_URL?.replace(/\/$/, "") || undefined,
  };
}

/** The server's public origin, e.g. https://my-app.vercel.app */
export function baseUrl(req: Request, cfg?: OAuthConfig | null): string {
  if (cfg?.publicBaseUrl) return cfg.publicBaseUrl;
  const url = new URL(req.url);
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host"))?.split(",")[0].trim();
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0].trim() || url.protocol.replace(":", "");
  return host && /^[A-Za-z0-9.\-\[\]:]+$/.test(host) ? `${proto === "http" ? "http" : "https"}://${host}` : url.origin;
}

export function isAllowedRedirect(uri: string, cfg: OAuthConfig): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (DEFAULT_REDIRECTS.includes(uri) || cfg.extraRedirects.includes(uri)) return true;
  const loopback = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  return u.protocol === "http:" && loopback;
}

// ---------- small response helpers ----------

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version",
};

export function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...CORS, ...extra },
  });
}

export function corsPreflight(): Response {
  return new Response(null, { status: 204, headers: CORS });
}

function oauthError(error: string, description: string, status = 400): Response {
  return json({ error, error_description: description }, status);
}

function plainError(message: string, status = 400): Response {
  return new Response(message, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}

function redirect(to: string): Response {
  return new Response(null, { status: 302, headers: { location: to, "cache-control": "no-store" } });
}

function withParams(uri: string, params: Record<string, string | undefined>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
  return u.toString();
}

async function formOrJson(req: Request): Promise<Record<string, string>> {
  const ct = req.headers.get("content-type") ?? "";
  const text = await req.text();
  if (ct.includes("application/json")) {
    try {
      const obj = JSON.parse(text);
      return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, String(v)]));
    } catch {
      return {};
    }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

const now = () => Math.floor(Date.now() / 1000);

// ---------- metadata ----------

export function protectedResourceMetadata(req: Request, cfg: OAuthConfig): Response {
  const base = baseUrl(req, cfg);
  return json({
    resource: `${base}/api/mcp`,
    authorization_servers: [base],
    bearer_methods_supported: ["header"],
    resource_name: "Slack (read-only)",
  });
}

export function authorizationServerMetadata(req: Request, cfg: OAuthConfig): Response {
  const base = baseUrl(req, cfg);
  return json({
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: ["slack:read"],
  });
}

/** The header a 401 from /api/mcp carries, so Claude can find the sign-in. */
export function wwwAuthenticate(req: Request, cfg: OAuthConfig): string {
  return `Bearer resource_metadata="${baseUrl(req, cfg)}/.well-known/oauth-protected-resource/api/mcp"`;
}

// ---------- dynamic client registration (RFC 7591) ----------

type ClientBlob = { typ: "client"; ru: string[]; am: string; name?: string; iat: number };

export async function register(req: Request, cfg: OAuthConfig): Promise<Response> {
  let body: any;
  try {
    body = await req.json();
  } catch {
    return oauthError("invalid_client_metadata", "Body must be JSON.");
  }
  const redirectUris: unknown = body?.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > 5) {
    return oauthError("invalid_redirect_uri", "redirect_uris must list 1 to 5 URIs.");
  }
  for (const uri of redirectUris) {
    if (typeof uri !== "string" || !isAllowedRedirect(uri, cfg)) {
      return oauthError("invalid_redirect_uri", `Redirect URI not allowed: ${String(uri)}`);
    }
  }
  const requested = typeof body.token_endpoint_auth_method === "string" ? body.token_endpoint_auth_method : "none";
  const am = ["none", "client_secret_post", "client_secret_basic"].includes(requested) ? requested : "none";
  const name = typeof body.client_name === "string" ? body.client_name.slice(0, 100) : undefined;
  const iat = now();
  const clientId = seal(cfg.key, { typ: "client", ru: redirectUris, am, name, iat } satisfies ClientBlob);
  const out: Record<string, unknown> = {
    client_id: clientId,
    client_id_issued_at: iat,
    redirect_uris: redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: am,
  };
  if (name) out.client_name = name;
  if (am !== "none") {
    out.client_secret = clientSecretFor(cfg.key, clientId);
    out.client_secret_expires_at = 0;
  }
  return json(out, 201);
}

function openClient(cfg: OAuthConfig, clientId: string | null | undefined): ClientBlob | null {
  return open<ClientBlob>(cfg.key, clientId, "client");
}

// ---------- authorize: check the client, then send the person to Slack ----------

type StateBlob = { typ: "state"; cid: string; ru: string; st?: string; cc: string; exp: number };

export function authorize(req: Request, cfg: OAuthConfig): Response {
  const q = new URL(req.url).searchParams;
  const clientId = q.get("client_id");
  const client = openClient(cfg, clientId);
  if (!client || !clientId) return plainError("Unknown client. Remove the connector in Claude and add it again.");

  const redirectUri = q.get("redirect_uri") ?? (client.ru.length === 1 ? client.ru[0] : null);
  if (!redirectUri || !client.ru.includes(redirectUri)) return plainError("redirect_uri doesn't match this client.");

  const state = q.get("state") ?? undefined;
  const fail = (error: string, desc: string) => redirect(withParams(redirectUri, { error, error_description: desc, state }));

  if (q.get("response_type") !== "code") return fail("unsupported_response_type", "Only response_type=code is supported.");
  const challenge = q.get("code_challenge");
  if (!challenge || q.get("code_challenge_method") !== "S256") return fail("invalid_request", "PKCE with S256 is required.");

  const sealedState = seal(cfg.key, {
    typ: "state",
    cid: sha256b64url(clientId),
    ru: redirectUri,
    st: state,
    cc: challenge,
    exp: now() + STATE_TTL_SECONDS,
  } satisfies StateBlob);

  const slackUrl = new URL(`${cfg.slackOAuthBase}/oauth/v2/authorize`);
  slackUrl.searchParams.set("client_id", cfg.slackClientId);
  slackUrl.searchParams.set("user_scope", USER_SCOPES.join(","));
  slackUrl.searchParams.set("redirect_uri", `${baseUrl(req, cfg)}/oauth/slack/callback`);
  slackUrl.searchParams.set("state", sealedState);
  return redirect(slackUrl.toString());
}

// ---------- Slack sends the person back here ----------

type CodeBlob = { typ: "code"; cid: string; ru: string; cc: string; tok: string; uid?: string; tid?: string; exp: number };

export async function slackCallback(req: Request, cfg: OAuthConfig): Promise<Response> {
  const q = new URL(req.url).searchParams;
  const st = open<StateBlob>(cfg.key, q.get("state"), "state");
  if (!st) return plainError("This sign-in link has expired. Go back to Claude and try connecting again.");
  const back = (params: Record<string, string | undefined>) => redirect(withParams(st.ru, { ...params, state: st.st }));

  const slackError = q.get("error");
  if (slackError) return back({ error: "access_denied", error_description: `Slack: ${slackError}` });
  const slackCode = q.get("code");
  if (!slackCode) return back({ error: "server_error", error_description: "Slack didn't return a code." });

  let data: any;
  try {
    const res = await fetch(`${cfg.slackApiBase}/oauth.v2.access`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: cfg.slackClientId,
        client_secret: cfg.slackClientSecret,
        code: slackCode,
        redirect_uri: `${baseUrl(req, cfg)}/oauth/slack/callback`,
      }),
    });
    data = await res.json();
  } catch {
    return back({ error: "server_error", error_description: "Couldn't reach Slack." });
  }
  const token: unknown = data?.authed_user?.access_token;
  if (!data?.ok || typeof token !== "string" || !token.startsWith("xoxp-")) {
    return back({ error: "server_error", error_description: `Slack sign-in failed: ${data?.error ?? "no user token"}` });
  }

  const code = seal(cfg.key, {
    typ: "code",
    cid: st.cid,
    ru: st.ru,
    cc: st.cc,
    tok: token,
    uid: data.authed_user?.id,
    tid: data.team?.id,
    exp: now() + CODE_TTL_SECONDS,
  } satisfies CodeBlob);
  return back({ code });
}

// ---------- token endpoint ----------

type AccessBlob = { typ: "access"; tok: string; uid?: string; tid?: string; exp: number };
type RefreshBlob = { typ: "refresh"; cid: string; tok: string; uid?: string; tid?: string; exp: number };

function issueTokens(cfg: OAuthConfig, cid: string, tok: string, uid?: string, tid?: string): Response {
  const t = now();
  const access = seal(cfg.key, { typ: "access", tok, uid, tid, exp: t + ACCESS_TTL_SECONDS } satisfies AccessBlob);
  const refresh = seal(cfg.key, { typ: "refresh", cid, tok, uid, tid, exp: t + REFRESH_TTL_SECONDS } satisfies RefreshBlob);
  return json({
    access_token: access,
    token_type: "Bearer",
    expires_in: ACCESS_TTL_SECONDS,
    refresh_token: refresh,
    scope: "slack:read",
  });
}

function clientCredentials(req: Request, p: Record<string, string>): { id?: string; secret?: string } {
  const auth = req.headers.get("authorization");
  if (auth?.toLowerCase().startsWith("basic ")) {
    const decoded = Buffer.from(auth.slice(6).trim(), "base64").toString("utf8");
    const i = decoded.indexOf(":");
    if (i > 0) return { id: decodeURIComponent(decoded.slice(0, i)), secret: decodeURIComponent(decoded.slice(i + 1)) };
  }
  return { id: p.client_id, secret: p.client_secret };
}

export async function token(req: Request, cfg: OAuthConfig): Promise<Response> {
  const p = await formOrJson(req);
  const creds = clientCredentials(req, p);
  const client = openClient(cfg, creds.id);
  if (!client || !creds.id) return oauthError("invalid_client", "Unknown client.", 401);
  if (client.am !== "none") {
    if (!creds.secret || !safeEqual(creds.secret, clientSecretFor(cfg.key, creds.id))) {
      return oauthError("invalid_client", "Client authentication failed.", 401);
    }
  }
  const cid = sha256b64url(creds.id);

  if (p.grant_type === "authorization_code") {
    const code = open<CodeBlob>(cfg.key, p.code, "code");
    if (!code || code.cid !== cid) return oauthError("invalid_grant", "Code is invalid or expired.");
    if (p.redirect_uri && p.redirect_uri !== code.ru) return oauthError("invalid_grant", "redirect_uri mismatch.");
    if (!p.code_verifier || !safeEqual(sha256b64url(p.code_verifier), code.cc)) {
      return oauthError("invalid_grant", "PKCE check failed.");
    }
    return issueTokens(cfg, cid, code.tok, code.uid, code.tid);
  }

  if (p.grant_type === "refresh_token") {
    const r = open<RefreshBlob>(cfg.key, p.refresh_token, "refresh");
    if (!r || r.cid !== cid) return oauthError("invalid_grant", "Refresh token is invalid or expired.");
    // Make sure the person hasn't revoked the app in Slack since signing in.
    try {
      const res = await fetch(`${cfg.slackApiBase}/auth.test`, {
        method: "POST",
        headers: { authorization: `Bearer ${r.tok}`, "content-type": "application/x-www-form-urlencoded" },
        body: "",
      });
      const data: any = await res.json();
      if (!data?.ok) return oauthError("invalid_grant", "Slack access was revoked. Sign in again.");
    } catch {
      return oauthError("temporarily_unavailable", "Couldn't reach Slack.", 503);
    }
    return issueTokens(cfg, cid, r.tok, r.uid, r.tid);
  }

  return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
}

/** Returns the signed-in person's Slack token if the bearer is a valid access token. */
export function slackTokenFromAccess(cfg: OAuthConfig, bearer: string | null): string | null {
  return open<AccessBlob>(cfg.key, bearer, "access")?.tok ?? null;
}
