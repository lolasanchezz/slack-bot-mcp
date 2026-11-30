/**
 * A tiny read-only Slack Web API client.
 *
 * Only calls methods that read data. There is deliberately no way to post,
 * edit, react or delete through this client.
 */

const READ_METHODS = new Set([
  "auth.test",
  "search.messages",
  "users.conversations",
  "conversations.history",
  "conversations.replies",
  "conversations.info",
  "users.info",
  "users.lookupByEmail",
]);

export class SlackError extends Error {
  readonly code: string;
  readonly needed?: string;

  constructor(code: string, needed?: string) {
    super(
      code === "missing_scope" && needed
        ? `Slack says the token is missing the "${needed}" scope. Add it under User Token Scopes in the Slack app, then reinstall the app and update SLACK_USER_TOKEN (or, with Sign in with Slack, remove and re-add the connector).`
        : `Slack API error: ${code}`,
    );
    this.code = code;
    this.needed = needed;
  }
}

type Params = Record<string, string | number | boolean | undefined>;

export class SlackClient {
  private userCache = new Map<string, Promise<string>>();
  private readonly token: string;
  private readonly baseUrl: string;

  constructor(token: string, baseUrl: string = "https://slack.com/api") {
    this.token = token;
    this.baseUrl = baseUrl;
  }

  async call<T = any>(method: string, params: Params = {}): Promise<T> {
    if (!READ_METHODS.has(method)) {
      throw new Error(`Refusing to call ${method}: this connector is read-only.`);
    }
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") body.set(k, String(v));
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch(`${this.baseUrl}/${method}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
      });
      if (res.status === 429 && attempt === 0) {
        const wait = Math.min(Number(res.headers.get("retry-after") ?? "1"), 10);
        await new Promise((r) => setTimeout(r, wait * 1000));
        continue;
      }
      if (res.status === 429) throw new SlackError("rate_limited");
      const json = (await res.json()) as any;
      if (!json.ok) throw new SlackError(json.error ?? `http_${res.status}`, json.needed);
      return json as T;
    }
    throw new SlackError("rate_limited");
  }

  /** Display name for a user ID, cached for the life of this client (one request). */
  userName(id: string): Promise<string> {
    let p = this.userCache.get(id);
    if (!p) {
      p = this.call("users.info", { user: id })
        .then((r) => {
          const u = r.user ?? {};
          return u.profile?.display_name || u.real_name || u.name || id;
        })
        .catch(() => id);
      this.userCache.set(id, p);
    }
    return p;
  }

  /** Replaces <@U123> mentions with @Name so text reads naturally. */
  async readableText(text: string | undefined): Promise<string> {
    if (!text) return "";
    const ids = [...new Set([...text.matchAll(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g)].map((m) => m[1]))];
    const names = await Promise.all(ids.slice(0, 20).map((id) => this.userName(id)));
    let out = text;
    ids.slice(0, 20).forEach((id, i) => {
      out = out.replace(new RegExp(`<@${id}(?:\\|[^>]*)?>`, "g"), `@${names[i]}`);
    });
    return out;
  }
}

/** Slack timestamps are "seconds.micro" strings. */
export function tsToIso(ts: string | undefined): string | undefined {
  if (!ts) return undefined;
  const n = Number(ts);
  return Number.isFinite(n) ? new Date(n * 1000).toISOString() : undefined;
}

/** Accepts a Slack ts, unix seconds, or an ISO date, and returns a Slack-style ts. */
export function toSlackTs(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (/^\d+(\.\d+)?$/.test(value)) return value;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new Error(`Couldn't read "${value}" as a date or Slack timestamp.`);
  return (ms / 1000).toFixed(6);
}

export function looksLikeConversationId(s: string): boolean {
  return /^[CGD][A-Z0-9]{6,}$/.test(s);
}
