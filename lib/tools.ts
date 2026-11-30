import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { currentIdentity } from "./context.ts";
import { SlackClient, SlackError, looksLikeConversationId, toSlackTs, tsToIso } from "./slack";

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function fail(err: unknown): ToolResult {
  const msg = err instanceof SlackError || err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text", text: msg }], isError: true };
}

/** Builds a client for whoever this request runs as. Never falls back to another person's token. */
function makeClient(): SlackClient {
  const who = currentIdentity();
  if (!who) throw new Error("No signed-in Slack identity for this request.");
  if (!who.slackToken) throw new Error("SLACK_USER_TOKEN isn't set on the server.");
  return new SlackClient(who.slackToken, process.env.SLACK_API_BASE || undefined);
}

/** Wraps a handler so each call gets a fresh client (and name cache) and errors become tool errors. */
function run<A>(fn: (slack: SlackClient, args: A) => Promise<unknown>) {
  return async (args: A): Promise<ToolResult> => {
    try {
      return ok(await fn(makeClient(), args));
    } catch (e) {
      return fail(e);
    }
  };
}

async function shapeMessage(slack: SlackClient, m: any) {
  return {
    ts: m.ts,
    time: tsToIso(m.ts),
    user: m.user ? await slack.userName(m.user) : m.username ?? m.bot_profile?.name,
    user_id: m.user,
    text: await slack.readableText(m.text),
    thread_ts: m.thread_ts && m.thread_ts !== m.ts ? m.thread_ts : undefined,
    reply_count: m.reply_count || undefined,
    files: m.files?.map((f: any) => f.name ?? f.title) ?? undefined,
    subtype: m.subtype,
  };
}

/** Lists conversations the user belongs to, optionally across pages until a name matches. */
async function listMyConversations(
  slack: SlackClient,
  opts: { types: string; limit: number; cursor?: string; nameContains?: string; maxPages?: number },
) {
  const needle = opts.nameContains?.toLowerCase().replace(/^#/, "");
  const out: any[] = [];
  let cursor = opts.cursor;
  const maxPages = needle ? (opts.maxPages ?? 10) : 1;
  for (let page = 0; page < maxPages; page++) {
    const r = await slack.call("users.conversations", {
      types: opts.types,
      exclude_archived: true,
      limit: needle ? 200 : opts.limit,
      cursor,
    });
    for (const c of r.channels ?? []) {
      const dmWith = c.is_im && c.user ? await slack.userName(c.user) : undefined;
      const row = {
        id: c.id,
        name: c.name ?? (dmWith ? `DM with ${dmWith}` : undefined),
        type: c.is_im ? "dm" : c.is_mpim ? "group_dm" : c.is_private ? "private_channel" : "public_channel",
        dm_with_user_id: c.is_im ? c.user : undefined,
      };
      if (!needle || row.name?.toLowerCase().includes(needle)) out.push(row);
    }
    cursor = r.response_metadata?.next_cursor || undefined;
    if (!cursor || (needle && out.length >= opts.limit)) break;
  }
  return { conversations: out.slice(0, opts.limit), next_cursor: cursor };
}

/** Accepts a conversation ID, or a channel name like "#general", and returns an ID. */
async function resolveConversation(slack: SlackClient, channel: string): Promise<string> {
  const c = channel.trim();
  if (looksLikeConversationId(c)) return c;
  const name = c.replace(/^#/, "").toLowerCase();
  const { conversations } = await listMyConversations(slack, {
    types: "public_channel,private_channel,mpim,im",
    limit: 50,
    nameContains: name,
    maxPages: 20,
  });
  const exact = conversations.find((x) => x.name?.toLowerCase() === name);
  const hit = exact ?? (conversations.length === 1 ? conversations[0] : undefined);
  if (!hit) {
    throw new Error(
      conversations.length
        ? `"${channel}" matches several conversations: ${conversations.map((x) => `${x.name} (${x.id})`).join(", ")}. Pass the ID instead.`
        : `Couldn't find a conversation you're in called "${channel}". Use slack_list_conversations, or pass the channel ID.`,
    );
  }
  return hit.id;
}

export function registerSlackTools(server: McpServer) {
  server.registerTool(
    "slack_search_messages",
    {
      title: "Search Slack messages",
      description:
        "Search messages across the Slack workspace the way the Slack search box does. Supports Slack search modifiers such as from:@name, in:#channel, to:@name, before:2026-11-01, after:2026-10-01, has:link, is:thread and \"exact phrases\". Returns matches with channel, author, time, text and a permalink.",
      inputSchema: z.object({
        query: z.string().min(1).describe("Slack search query, modifiers allowed"),
        count: z.number().int().min(1).max(100).default(20).describe("Results per page (max 100)"),
        page: z.number().int().min(1).default(1).describe("Page number, starting at 1"),
        sort: z.enum(["score", "timestamp"]).default("timestamp").describe("Order by relevance or by time"),
        sort_dir: z.enum(["asc", "desc"]).default("desc"),
      }),
      annotations: READ_ONLY,
    },
    run(async (slack, a: { query: string; count: number; page: number; sort: string; sort_dir: string }) => {
      const r = await slack.call("search.messages", {
        query: a.query,
        count: a.count,
        page: a.page,
        sort: a.sort,
        sort_dir: a.sort_dir,
      });
      const m = r.messages ?? {};
      const matches = await Promise.all(
        (m.matches ?? []).map(async (x: any) => ({
          channel: x.channel?.is_im ? "DM" : x.channel?.name ? `#${x.channel.name}` : undefined,
          channel_id: x.channel?.id,
          user: x.user ? await slack.userName(x.user) : x.username,
          time: tsToIso(x.ts),
          ts: x.ts,
          text: await slack.readableText(x.text),
          permalink: x.permalink,
        })),
      );
      return {
        total: m.total ?? m.paging?.total,
        page: m.paging?.page ?? a.page,
        pages: m.paging?.pages,
        matches,
      };
    }),
  );

  server.registerTool(
    "slack_list_conversations",
    {
      title: "List my Slack conversations",
      description:
        "List the channels, private channels, group DMs and DMs you're a member of. Use name_contains to find one by name (for a DM, the other person's name). Returns IDs to pass to the other tools.",
      inputSchema: z.object({
        types: z
          .string()
          .default("public_channel,private_channel,mpim,im")
          .describe("Comma-separated: public_channel, private_channel, mpim, im"),
        name_contains: z.string().optional().describe("Only return conversations whose name contains this text"),
        limit: z.number().int().min(1).max(200).default(100),
        cursor: z.string().optional().describe("next_cursor from a previous call"),
      }),
      annotations: READ_ONLY,
    },
    run(async (slack, a: { types: string; name_contains?: string; limit: number; cursor?: string }) =>
      listMyConversations(slack, { types: a.types, limit: a.limit, cursor: a.cursor, nameContains: a.name_contains }),
    ),
  );

  server.registerTool(
    "slack_read_channel",
    {
      title: "Read a Slack channel or DM",
      description:
        "Read recent messages from a channel, private channel, group DM or DM, newest first. Pass an ID (C…, G…, D…) or a channel name like #general. Narrow by time with oldest/latest (ISO date or Slack ts).",
      inputSchema: z.object({
        channel: z.string().min(1).describe("Conversation ID or #channel-name"),
        limit: z.number().int().min(1).max(200).default(30),
        oldest: z.string().optional().describe("Only messages after this (ISO date or Slack ts)"),
        latest: z.string().optional().describe("Only messages before this (ISO date or Slack ts)"),
        cursor: z.string().optional().describe("next_cursor from a previous call"),
      }),
      annotations: READ_ONLY,
    },
    run(async (slack, a: { channel: string; limit: number; oldest?: string; latest?: string; cursor?: string }) => {
      const id = await resolveConversation(slack, a.channel);
      const r = await slack.call("conversations.history", {
        channel: id,
        limit: a.limit,
        oldest: toSlackTs(a.oldest),
        latest: toSlackTs(a.latest),
        cursor: a.cursor,
      });
      return {
        channel_id: id,
        messages: await Promise.all((r.messages ?? []).map((m: any) => shapeMessage(slack, m))),
        has_more: r.has_more ?? false,
        next_cursor: r.response_metadata?.next_cursor || undefined,
      };
    }),
  );

  server.registerTool(
    "slack_read_thread",
    {
      title: "Read a Slack thread",
      description: "Read a thread: the parent message and its replies, oldest first. Needs the channel and the parent message's ts.",
      inputSchema: z.object({
        channel: z.string().min(1).describe("Conversation ID or #channel-name"),
        ts: z.string().min(1).describe("ts of the thread's parent message"),
        limit: z.number().int().min(1).max(200).default(100),
        cursor: z.string().optional(),
      }),
      annotations: READ_ONLY,
    },
    run(async (slack, a: { channel: string; ts: string; limit: number; cursor?: string }) => {
      const id = await resolveConversation(slack, a.channel);
      const r = await slack.call("conversations.replies", { channel: id, ts: a.ts, limit: a.limit, cursor: a.cursor });
      return {
        channel_id: id,
        messages: await Promise.all((r.messages ?? []).map((m: any) => shapeMessage(slack, m))),
        has_more: r.has_more ?? false,
        next_cursor: r.response_metadata?.next_cursor || undefined,
      };
    }),
  );

  server.registerTool(
    "slack_get_channel_info",
    {
      title: "Get Slack channel info",
      description: "Get a conversation's name, topic, purpose and member count.",
      inputSchema: z.object({ channel: z.string().min(1).describe("Conversation ID or #channel-name") }),
      annotations: READ_ONLY,
    },
    run(async (slack, a: { channel: string }) => {
      const id = await resolveConversation(slack, a.channel);
      const r = await slack.call("conversations.info", { channel: id, include_num_members: true });
      const c = r.channel ?? {};
      return {
        id: c.id,
        name: c.name,
        is_private: c.is_private,
        is_im: c.is_im,
        topic: c.topic?.value,
        purpose: c.purpose?.value,
        num_members: c.num_members,
        created: c.created ? new Date(c.created * 1000).toISOString() : undefined,
      };
    }),
  );

  server.registerTool(
    "slack_get_user",
    {
      title: "Look up a Slack user",
      description:
        "Look up a person by Slack user ID (U…), or by email address. Email lookup needs the users:read.email scope.",
      inputSchema: z.object({
        user_id: z.string().optional().describe("Slack user ID, like U012ABC"),
        email: z.string().email().optional().describe("Their email address"),
      }),
      annotations: READ_ONLY,
    },
    run(async (slack, a: { user_id?: string; email?: string }) => {
      if (!a.user_id && !a.email) throw new Error("Pass user_id or email.");
      const r = a.user_id
        ? await slack.call("users.info", { user: a.user_id })
        : await slack.call("users.lookupByEmail", { email: a.email });
      const u = r.user ?? {};
      return {
        id: u.id,
        handle: u.name,
        real_name: u.real_name,
        display_name: u.profile?.display_name,
        title: u.profile?.title,
        time_zone: u.tz,
        is_bot: u.is_bot,
        deleted: u.deleted,
      };
    }),
  );

  server.registerTool(
    "slack_whoami",
    {
      title: "Check the Slack connection",
      description: "Show which Slack workspace and user this connector is signed in as.",
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    run(async (slack) => {
      const r = await slack.call("auth.test");
      return { workspace: r.team, workspace_url: r.url, user: r.user, user_id: r.user_id };
    }),
  );
}
