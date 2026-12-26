import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { type CallToolRequest, CallToolRequestSchema, type CallToolResult, CallToolResultSchema, ListToolsRequestSchema, type ListToolsResult, type Progress, type Tool } from "@modelcontextprotocol/sdk/types.js";

import { reaCallOptions, reaEnv, reaLaunch } from "../engine/rea";
import { tie } from "../lib/reaper";
import { hidePaths } from "./privacy";
import { joinSharedRea, REA_SHARE_ENV } from "./reaShare";

/** REA tools that would write names, comments and bookmarks behind Eleven's back, and the `eleven` tool to use instead. */
export const ELEVEN_OWNED: ReadonlyMap<string, string> = new Map([
  ["set_address_name", "rename_function"],
  ["set_addresses_names", "rename_function"],
  ["set_comment", "add_comment"],
  ["set_inline_comment", "add_comment"],
  ["set_bookmark", "bookmark"],
  ["unset_bookmark", "bookmark"],
  ["set_code_type", "set_code_type"],
  ["define_c_type", "define_c_type"],
  ["define_native_data_types", "define_c_type"],
  ["annotate_native_function", "rename_function, add_comment or set_signature"],
]);

function refusal(tool: string, instead: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: `${tool} isn't available here. Eleven keeps names, comments and bookmarks in the user's project, where they can see and undo them. Use the eleven server's ${instead} tool instead.` }] };
}

function env(): Record<string, string> {
  return { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), ...reaEnv() };
}

type Backend = {
  readonly instructions: string | undefined;
  readonly version: string;
  readonly list: () => Promise<readonly Tool[]>;
  readonly call: (params: CallToolRequest["params"], signal: AbortSignal, onprogress: (progress: Progress) => void) => Promise<unknown>;
  readonly close: () => Promise<void>;
};

/** The window's REA when Eleven is open, so agents share its one Ghidra. */
async function sharedBackend(): Promise<Backend | null> {
  const path = process.env[REA_SHARE_ENV];
  const shared = path ? await joinSharedRea(path) : null;
  if (!shared) return null;
  const families = process.env.REA_MCP_TOOL_FAMILIES ?? "";
  return {
    instructions: undefined,
    version: "shared",
    list: () => shared.list(families),
    call: shared.call,
    close: async () => shared.close(),
  };
}

/** A REA of this proxy's own, for agents started outside a window. */
async function ownBackend(): Promise<Backend> {
  const { command, args } = reaLaunch();
  const rea = new Client({ name: "eleven", version: "0.1.0" });
  const transport = new StdioClientTransport({ command, args: [...args], env: env(), stderr: "inherit" });
  await rea.connect(transport);
  tie(transport.pid ?? undefined);
  return {
    instructions: rea.getInstructions(),
    version: rea.getServerVersion()?.version ?? "0",
    list: async () => (await rea.listTools()).tools,
    call: (params, signal, onprogress) => rea.callTool(params, undefined, { signal, ...reaCallOptions(), onprogress }),
    close: () => rea.close(),
  };
}

/** REA for agents: every tool passes through except the ones whose changes belong in Eleven's project. */
export async function runReaProxy(): Promise<void> {
  const rea = (await sharedBackend()) ?? (await ownBackend());
  const server = new Server(
    { name: "rea", version: rea.version },
    { capabilities: { tools: {} }, ...(rea.instructions ? { instructions: rea.instructions } : {}) },
  );
  server.setRequestHandler(ListToolsRequestSchema, async (): Promise<ListToolsResult> => {
    const tools = await rea.list();
    return { tools: tools.filter((tool) => !ELEVEN_OWNED.has(tool.name)) };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<CallToolResult> => {
    const instead = ELEVEN_OWNED.get(request.params.name);
    if (instead) return refusal(request.params.name, instead);
    const token = request.params._meta?.progressToken;
    const result = await rea.call({ name: request.params.name, ...(request.params.arguments ? { arguments: request.params.arguments } : {}) }, extra.signal, (progress) => {
      if (token !== undefined) void extra.sendNotification({ method: "notifications/progress", params: { ...progress, progressToken: token } });
    });
    const parsed = CallToolResultSchema.safeParse(JSON.parse(hidePaths(JSON.stringify(result))));
    return parsed.success ? parsed.data : { content: [{ type: "text", text: hidePaths(JSON.stringify(result)) }] };
  });
  const shutdown = async (): Promise<void> => {
    try {
      await rea.close();
    } finally {
      process.exit(0);
    }
  };
  process.stdin.once("end", () => void shutdown());
  process.stdin.once("close", () => void shutdown());
  await server.connect(new StdioServerTransport());
}
