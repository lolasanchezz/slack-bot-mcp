# Slack read-only connector for Claude

A small MCP server that lets Claude read Slack: search, channels, DMs, threads and people. It can't post, react, edit or delete anything. It runs on Vercel.

There are two ways to connect, and they can run side by side:

- **Sign in with Slack (shareable):** anyone in the workspace adds the plain URL, signs in with Slack, and Claude reads *their own* Slack. The URL holds no secret. See [Sign in with Slack](#sign-in-with-slack).
- **Secret link (just you):** the URL holds a secret, and Claude reads Slack as the one account whose token is in `SLACK_USER_TOKEN`. That's steps 1 to 4 below.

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
- **Read-only, twice over.** The Slack app only has read scopes, and the code refuses to call any Slack method that isn't on its read list.
- **The Slack token stays on Vercel.** It's only in an environment variable and is never sent to Claude.
- **What other people write reaches Claude.** Slack messages from anyone in the workspace show up as content. Claude treats them as information, not instructions, but keep that in mind.

## Sign in with Slack

With this on, the plain URL `https://<your-app>.vercel.app/api/mcp` asks each person to sign in with Slack. After they approve, Claude reads that person's own Slack, never anyone else's.

### Turn it on

1. **Slack app, Redirect URL.** In the Slack app's settings, open **OAuth & Permissions**. Under **Redirect URLs**, click **Add New Redirect URL**, enter the URL below, then click **Save URLs**:

   ```
   https://<your-app>.vercel.app/oauth/slack/callback
   ```

2. **Slack app, credentials.** Open **Basic Information**. Under **App Credentials**, you'll need the **Client ID** and the **Client Secret**.
3. **Make an encryption key** (a second random value, separate from `MCP_SECRET`):

   ```
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```

4. **Vercel, environment variables.** In the project's **Settings > Environment Variables**, add:
   - `SLACK_CLIENT_ID`: the Client ID
   - `SLACK_CLIENT_SECRET`: the Client Secret
   - `OAUTH_ENCRYPTION_KEY`: the key from step 3
   - `PUBLIC_BASE_URL`: your production URL, like `https://<your-app>.vercel.app` (no slash at the end). It has to match the Redirect URL above.

   Then redeploy.
5. **Claude.** Add a custom connector with the URL `https://<your-app>.vercel.app/api/mcp` (no secret). Claude finds the sign-in on its own and shows a **Connect** button that opens Slack.

The app still has to be installed in the workspace (step 1 of Setup, admin approval included). After that, anyone in the workspace can sign in with their own account.

To share it across a Claude organization, an Owner can add the plain URL as a custom connector for everyone in the organization's settings. Each person still signs in with their own Slack.

### How sign-in works

- This server is a small OAuth 2.1 server with dynamic client registration and PKCE, which is what Claude expects. It sends people to Slack's own sign-in and asks only for the read-only user scopes in the manifest.
- **Nothing is stored on the server.** Each person's Slack token is encrypted (AES-256-GCM) into the access token Claude holds. Access tokens last an hour, and Claude renews them with a refresh token that lasts 90 days from its last use.
- Before each renewal, the server checks with Slack that the person hasn't revoked the app. Revoking it in Slack ends their access within the hour.
- Sign-in only returns to Claude (`claude.ai` and `claude.com`) or to a local address like `http://localhost:…` for local MCP clients. To allow another exact callback URL, list it in `OAUTH_EXTRA_REDIRECT_URIS`, comma-separated.
- Changing `OAUTH_ENCRYPTION_KEY` signs everyone out at once.
- The secret link keeps working as before. If you don't want it anymore, remove `MCP_SECRET` and `SLACK_USER_TOKEN` from Vercel and redeploy.

### If something leaks

- **The URL:** change `MCP_SECRET` in Vercel, redeploy, then remove the connector in Claude and add it again with the new URL.
- **The Slack token:** in the Slack app's settings, open **OAuth & Permissions**, revoke the token, reinstall, and update `SLACK_USER_TOKEN` in Vercel.
- **`OAUTH_ENCRYPTION_KEY` or `SLACK_CLIENT_SECRET`:** change the key in Vercel (and regenerate the client secret in the Slack app's **Basic Information**, then update it in Vercel), and redeploy. Everyone signs in again.
- **To shut it all off:** uninstall the Slack app from the workspace.

## Running it locally

```
npm install
cp .env.example .env.local   # then fill in the values you need
npm run dev
npx @modelcontextprotocol/inspector --cli http://localhost:3000/api/mcp/YOUR_MCP_SECRET --transport http --method tools/list
```

`npm test` builds the app and runs it against a fake Slack, so it needs no real token.

## How it's built

- Next.js on Vercel, with `mcp-handler` v2 and the MCP TypeScript SDK v2 (`@modelcontextprotocol/server`), Streamable HTTP transport, stateless.
- `app/api/mcp/[secret]/route.ts`: the secret-in-URL endpoint.
- `app/api/mcp/route.ts`: the plain endpoint, for Sign in with Slack or a bearer-header secret.
- `app/.well-known/*` and `app/oauth/*`: the sign-in (discovery metadata, client registration, authorize, Slack callback, token). The logic is in `lib/oauth.ts`, and `lib/seal.ts` does the encryption.
- `lib/context.ts`: which Slack account the current request runs as. Tools refuse to run without one, so a request never falls back to someone else's token.
- `lib/tools.ts`: the tools. `lib/slack.ts`: the read-only Slack client. `lib/auth.ts`: the constant-time secret check.
