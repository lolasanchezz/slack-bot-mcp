# Slack read-only connector for Claude

A small MCP server that lets Claude read your Slack: search, channels, DMs, threads and people. It can't post, react, edit or delete anything. It runs on Vercel and uses your own Slack user token, so Claude sees exactly what you can see in Slack, and nothing more.

## What Claude gets

| Tool | What it does |
| - | - |
| `slack_search_messages` | Slack search, with modifiers like `from:@sam in:#snowglobe after:2026-11-01` |
| `slack_list_conversations` | Your channels, private channels, group DMs and DMs, with a name filter |
| `slack_read_channel` | Recent messages in a channel or DM (by ID or `#name`), with date filters |
| `slack_read_thread` | A thread's parent and replies |
| `slack_get_channel_info` | Topic, purpose, member count |
| `slack_get_user` | A person by user ID, or by email |
| `slack_whoami` | Which workspace and account it's signed in as |

## Setup (about 15 minutes)

### 1. Create the Slack app

1. Go to https://api.slack.com/apps and click **Create New App**, then **From a manifest**.
2. Pick the **Hack Club** workspace.
3. Paste the contents of `slack-app-manifest.json` and create the app.
4. Open **OAuth & Permissions** and click **Install to Workspace**.
   - If it says **Request to Install**, Hack Club's Slack admins have to approve it first. Send the request and wait for the approval.
5. Copy the **User OAuth Token**. It starts with `xoxp-`. Treat it like a password.

Keep the app as a single-workspace app. Don't turn on public distribution: Slack only gives full read limits to internal apps.

### 2. Make a secret

Run this and keep the output:

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

### 3. Deploy to Vercel

1. In Vercel, click **Add New… > Project** and import the GitHub repo with this code.
2. Under **Environment Variables**, add:
   - `SLACK_USER_TOKEN`: the `xoxp-` token from step 1
   - `MCP_SECRET`: the secret from step 2
3. Click **Deploy**. Note the production URL, like `https://slack-readonly-mcp.vercel.app`.

### 4. Add it to Claude

1. In Claude, go to **Customize > Connectors** and click **Add custom connector**.
2. Name it `Slack (read-only)`.
3. For the URL, use your production URL plus `/api/mcp/` plus your secret:

```
https://slack-readonly-mcp.vercel.app/api/mcp/YOUR_MCP_SECRET
```

4. For **Authentication**, choose **No sign-in**, then click **Add**.
5. Ask Claude: "use slack_whoami". It should answer with your Hack Club account.

If you don't see **Add custom connector**, your Claude plan may only let an organization Owner add one.

## Security: how it's locked down

- **The URL is the key.** Anyone with the full URL can read everything your Slack account can read, DMs included. Requests with a wrong or missing secret get a plain 404. Keep the URL private, like a password.
- **Where the URL lives.** Claude stores it in your connector settings. Vercel's request logs also record paths, so the secret shows up there. Only people on your Vercel account can see those logs.
- **The header option.** If your Claude connector dialog has a **Request headers** section (it's in beta and not everyone has it), you can keep the secret out of the URL instead. Use `https://<your-app>.vercel.app/api/mcp` as the URL, choose **No sign-in**, and add the header `authorization` with the value `Bearer YOUR_MCP_SECRET`.
- **Why not OAuth?** OAuth would need a separate sign-in server. That's a lot of extra moving parts for a connector only you use.
- **Read-only, twice over.** The Slack app only has read scopes, and the code refuses to call any Slack method that isn't on its read list.
- **The Slack token stays on Vercel.** It's only in an environment variable and is never sent to Claude.
- **What other people write reaches Claude.** Slack messages from anyone in the workspace show up as content. Claude treats them as information, not instructions, but keep that in mind.

### If something leaks

- **The URL:** change `MCP_SECRET` in Vercel, redeploy, then remove the connector in Claude and add it again with the new URL.
- **The Slack token:** in the Slack app's settings, open **OAuth & Permissions**, revoke the token, reinstall, and update `SLACK_USER_TOKEN` in Vercel.
- **To shut it all off:** uninstall the Slack app from the workspace.

## Running it locally

```
npm install
cp .env.example .env.local   # then fill in both values
npm run dev
npx @modelcontextprotocol/inspector --cli http://localhost:3000/api/mcp/YOUR_MCP_SECRET --transport http --method tools/list
```

`npm test` builds the app and runs it against a fake Slack, so it needs no real token.

## How it's built

- Next.js on Vercel, with `mcp-handler` v2 and the MCP TypeScript SDK v2 (`@modelcontextprotocol/server`), Streamable HTTP transport, stateless.
- `app/api/mcp/[secret]/route.ts`: the secret-in-URL endpoint.
- `app/api/mcp/route.ts`: the bearer-header endpoint.
- `lib/tools.ts`: the tools. `lib/slack.ts`: the read-only Slack client. `lib/auth.ts`: the constant-time secret check.
