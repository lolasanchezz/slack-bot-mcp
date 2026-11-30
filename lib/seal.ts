import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Stateless, encrypted tokens (AES-256-GCM). Client IDs, authorization codes,
 * access tokens and refresh tokens are all sealed blobs, so the server needs
 * no database. Each blob carries a "typ" so one kind can never be used as another.
 *
 * Changing OAUTH_ENCRYPTION_KEY invalidates every blob at once (everyone signs in again).
 */

export type Sealed = Record<string, unknown> & { typ: string };

function keyFor(secret: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "slack-readonly-mcp", purpose, 32));
}

export function seal(secret: string, payload: Sealed): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(secret, "seal"), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString("base64url");
}

/** Returns the payload if the blob is genuine, of the expected type, and not expired. */
export function open<T extends Sealed>(secret: string, blob: string | null | undefined, typ: string, now = Date.now()): T | null {
  if (!blob || blob.length < 40 || blob.length > 8000) return null;
  try {
    const raw = Buffer.from(blob, "base64url");
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(raw.length - 16);
    const body = raw.subarray(12, raw.length - 16);
    const decipher = createDecipheriv("aes-256-gcm", keyFor(secret, "seal"), iv);
    decipher.setAuthTag(tag);
    const json = Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
    const payload = JSON.parse(json) as T;
    if (payload.typ !== typ) return null;
    if (typeof payload.exp === "number" && payload.exp * 1000 < now) return null;
    return payload;
  } catch {
    return null;
  }
}

/** A client secret derived from the client ID, for clients that register as confidential. */
export function clientSecretFor(secret: string, clientId: string): string {
  return createHmac("sha256", keyFor(secret, "client-secret")).update(clientId).digest("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

export function sha256b64url(s: string): string {
  return createHash("sha256").update(s).digest("base64url");
}
