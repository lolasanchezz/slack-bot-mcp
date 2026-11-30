import { createMcpHandler } from "mcp-handler";
import { registerSlackTools } from "./tools";

export const mcpHandler = createMcpHandler(
  (server) => {
    registerSlackTools(server);
  },
  {
    serverInfo: { name: "slack-readonly", version: "0.1.0" },
    instructions:
      "Read-only access to one person's Slack. There are no tools to post, react, edit or delete. Use slack_search_messages first for most questions; use slack_list_conversations to find a channel or DM ID.",
  },
);
