import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Which Slack token the current MCP request runs as.
 *
 * Every request sets this explicitly: the secret link runs as SLACK_USER_TOKEN,
 * a signed-in person runs as their own token. Tools refuse to run outside a
 * request context, so one person's request can never fall back to someone
 * else's token.
 */
export type RequestIdentity = { slackToken: string; mode: "secret" | "oauth" };

const store = new AsyncLocalStorage<RequestIdentity>();

export function runAs<T>(identity: RequestIdentity, fn: () => T): T {
  return store.run(identity, fn);
}

export function currentIdentity(): RequestIdentity | undefined {
  return store.getStore();
}
