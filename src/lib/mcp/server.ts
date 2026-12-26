import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { branchTools } from '@/lib/mcp/branch-tools';
import { readTools } from '@/lib/mcp/read-tools';
import type { Tool } from '@/lib/mcp/tool';
import { writeTools } from '@/lib/mcp/write-tools';
import { TrackerDataError } from '@/lib/tracker-records';

const INSTRUCTIONS = `Finance Tracker holds the signed-in user's budget. Every website feature has a tool here, so never use a browser to edit it.

How the data works
- A branch is a separate projection of the same budget. Every edit names its branches. "Both" or "all" means one call listing each of them.
- Pocket is spending money. Savings is everything else. A purchase paid from savings is stored as a goal.
- Bills and income sources repeat on a schedule. Each payment or paycheck is identified by its original scheduled date, even after it moves or changes amount.

Before an edit
1. Call get_overview for the revision and branch names.
2. Call find_records for what the user described. If the record exists, edit it.
3. Pass the latest revision. Each edit returns the next one, so make edits one after another.

Rules from the user
- Never zero a record and add a replacement, split a payment, or add an entry to make totals match.
- A bill that posted on another date or for another amount: set_bill_payments on that payment. The same goes for one marked unpaid earlier.
- A paycheck that differed: set_paychecks with the full amount received. Never add the difference as one-time income.
- Not paid or received yet: set that payment to skip, or that paycheck to 0, only when the user says so.
- Time off: incomePause on save_goal, never zero paychecks.
- A price or due day that changes for good: change_bill_from_date.
- Log receipts line by line with plain item names. If the user hasn't said pocket or savings, ask.
- Leave hidden records alone unless the user names them.
- If a tool refuses, follow its message or ask the user. Do not work around it.
- After an edit, check the returned changes and tell the user what was saved.`;

const toResult = (value: unknown): CallToolResult => {
  if (value && typeof value === 'object' && 'file' in value) {
    const { file, fileName } = value as { file: string; fileName: string };
    return {
      content: [
        {
          type: 'resource',
          resource: {
            uri: `tracker://export/${fileName}`,
            mimeType:
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            blob: file,
          },
        },
      ],
    };
  }
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
};

const toError = (message: string): CallToolResult => ({
  content: [{ type: 'text', text: message }],
  isError: true,
});

export const tools: Tool[] = [...readTools, ...writeTools, ...branchTools];

type ToolListMessage = {
  result?: {
    tools?: Array<{
      securitySchemes?: unknown;
      _meta?: Record<string, unknown>;
    }>;
  };
};

export const mirrorToolSecuritySchemes = (payload: unknown) => {
  const messages = (
    Array.isArray(payload) ? payload : [payload]
  ) as ToolListMessage[];
  for (const message of messages) {
    for (const tool of message.result?.tools ?? []) {
      if (tool._meta?.securitySchemes) {
        tool.securitySchemes = tool._meta.securitySchemes;
      }
    }
  }
  return payload;
};

const runTool = async (
  tool: Tool,
  args: unknown,
  authInfo: AuthInfo | undefined,
) => {
  const userId = authInfo?.extra?.userId;
  if (typeof userId !== 'string' || !authInfo?.scopes.includes(tool.scope)) {
    return toError(`This connection was not given ${tool.scope} access.`);
  }
  try {
    return toResult(await tool.run(args as never, userId));
  } catch (error) {
    if (error instanceof TrackerDataError) return toError(error.message);
    throw error;
  }
};

type RegisterTool = (
  name: string,
  config: object,
  run: (
    args: unknown,
    extra: { authInfo?: AuthInfo },
  ) => Promise<CallToolResult>,
) => unknown;

export const createTrackerMcpServer = () => {
  const server = new McpServer(
    { name: 'finance-tracker', version: '2.0.0' },
    { instructions: INSTRUCTIONS },
  );
  const registerTool = server.registerTool.bind(server) as RegisterTool;
  for (const tool of tools) {
    registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: z.object(tool.input).strict(),
        annotations: {
          readOnlyHint: tool.scope === 'tracker:read',
          destructiveHint: tool.destructive ?? false,
          openWorldHint: false,
        },
        _meta: { securitySchemes: [{ type: 'oauth2', scopes: [tool.scope] }] },
      },
      (args, extra) => runTool(tool, args, extra.authInfo),
    );
  }
  return server;
};
