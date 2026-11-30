import { timingSafeEqual, createHash } from "node:crypto";

/** Secrets shorter than this are refused, so a weak value can't be used by mistake. */
export const MIN_SECRET_LENGTH = 32;

export type SecretCheck =
  | { ok: true }
  | { ok: false; reason: "not_configured" | "too_short" | "mismatch" };

/**
 * Compares a presented secret with MCP_SECRET in constant time.
 * Both sides are hashed first so the comparison never leaks the length.
 */
export function checkSecret(
  presented: string | null | undefined,
  expected: string | undefined = process.env.MCP_SECRET,
): SecretCheck {
  if (!expected) return { ok: false, reason: "not_configured" };
  if (expected.length < MIN_SECRET_LENGTH) return { ok: false, reason: "too_short" };
  if (!presented) return { ok: false, reason: "mismatch" };
  const a = createHash("sha256").update(presented).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b) ? { ok: true } : { ok: false, reason: "mismatch" };
}

/** Reads "Bearer <token>" from an Authorization header. */
export function bearerFrom(header: string | null): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : null;
}

/** Pulls the secret out of a path like /api/mcp/<secret>. */
export function secretFromPath(pathname: string): string | null {
  const m = /\/api\/mcp\/([^/]+)\/?$/.exec(pathname);
  return m ? decodeURIComponent(m[1]) : null;
}
