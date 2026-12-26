import { mkdirSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { dirname } from "node:path";
import { parentPort } from "node:worker_threads";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolRequest, ListToolsResult, Progress, Tool } from "@modelcontextprotocol/sdk/types.js";

import { parseShareRequest, type ShareReply, type ShareRequest } from "../bridge/reaShareWire";
import { errorMessage, isRecord, recordField, stringField } from "../lib/guards";
import { tie } from "../lib/reaper";
import { LaneQueue } from "../lib/serial";
import { type FromThread, type ReaConfig, TO_THREAD, type ToThread } from "./reaThreadWire";

const port = parentPort;
if (!port) throw new Error("The REA thread runs as a worker.");

const TARGET_CHANGES: ReadonlySet<string> = new Set(["open_binary", "close_binary", "set_current_document"]);

class ToolFailure extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

function send(message: FromThread): void {
  port?.postMessage(message);
}

const waitingConfigs = new Map<number, (config: ReaConfig) => void>();
let nextConfig = 1;

function config(objc: boolean, families: string | null): Promise<ReaConfig> {
  const id = nextConfig++;
  const answer = new Promise<ReaConfig>((resolve) => waitingConfigs.set(id, resolve));
  send({ type: "need-config", id, objc, families });
  return answer;
}

function transportFor({ command, args, env }: ReaConfig): StdioClientTransport {
  return new StdioClientTransport({ command, args, env, stderr: "ignore" });
}

/** Tools that answer a large result with only a summary unless asked for `detail: "complete"`. */
async function detailedTools(client: Client): Promise<ReadonlySet<string>> {
  const names = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : {});
    for (const tool of page.tools) if (isRecord(tool.inputSchema.properties) && "detail" in tool.inputSchema.properties) names.add(tool.name);
    cursor = page.nextCursor;
  } while (cursor);
  return names;
}

const queue = new LaneQueue();
let client: Client | null = null;
let detailed: Promise<ReadonlySet<string>> = Promise.resolve(new Set());
let timeout = 0;
/** Whether REA should skip Ghidra's Objective-C analyzer, and whether the running one does: REA reads it only at start. */
let objcWanted = false;
let objcRunning = false;

async function connect(): Promise<Client> {
  if (client && objcRunning === objcWanted) return client;
  if (client) {
    const old = client;
    client = null;
    await old.close();
  }
  const objc = objcWanted;
  const settings = await config(objc, null);
  const next = new Client({ name: "eleven", version: "0.1.0" });
  const transport = transportFor(settings);
  await next.connect(transport);
  const untie = tie(transport.pid ?? undefined);
  next.onclose = () => {
    untie();
    if (client !== next) return;
    client = null;
    send({ type: "closed" });
  };
  client = next;
  objcRunning = objc;
  timeout = settings.timeout;
  detailed = detailedTools(next).catch(() => new Set<string>());
  return next;
}

function errorFacts(code: string, details: Record<string, unknown> | undefined): string {
  const operation = stringField(details, "operation");
  const diagnostics = details?.diagnostics;
  return [code && `code ${code}`, operation && `during ${operation}`, diagnostics !== undefined && JSON.stringify(diagnostics)].filter(Boolean).join(", ");
}

/** REA's code, the step that failed and the engine's own diagnostics, so a failure says more than its summary. */
function toolError(content: unknown): Error {
  const text = Array.isArray(content) ? content.map((block) => stringField(block, "text") ?? "").join("") : "";
  try {
    const parsed: unknown = JSON.parse(text);
    const error = recordField(parsed, "error");
    const details = error?.details;
    const issue = isRecord(details) && Array.isArray(details.issues) ? stringField(details.issues[0], "message") : undefined;
    const code = stringField(error, "code") ?? "";
    const message = issue ?? stringField(error, "message") ?? text;
    const facts = issue ? "" : errorFacts(code, isRecord(details) ? details : undefined);
    return new ToolFailure(facts ? `${message}\n${facts}` : message, code);
  } catch {
    return new Error(text || "REA couldn't do that.");
  }
}

async function call(message: Extract<ToThread, { type: "call" }>): Promise<void> {
  objcWanted = message.objc;
  try {
    const json = await queue.run(message.lane, async () => {
      const live = await connect();
      const complete = !("detail" in message.args) && (await detailed).has(message.name);
      const args = complete ? { ...message.args, detail: "complete" } : message.args;
      const result = await live.callTool({ name: message.name, arguments: args }, undefined, {
        timeout,
        resetTimeoutOnProgress: true,
        onprogress: ({ message: step }) => {
          if (step) send({ type: "step", message: step });
        },
      });
      if (result.isError) throw toolError(result.content);
      return JSON.stringify(result.structuredContent ?? {});
    });
    send({ type: "done", id: message.id, json });
  } catch (err) {
    send({ type: "failed", id: message.id, message: errorMessage(err), code: err instanceof ToolFailure ? err.code : null });
  }
}

/** An agent's call, run after what the window is waiting on, so no agent starts a Ghidra of its own. */
function forAgent(params: CallToolRequest["params"], signal: AbortSignal, onprogress: (progress: Progress) => void): Promise<unknown> {
  return queue.run("agent", async () => {
    const result = await (await connect()).callTool(params, undefined, { timeout, resetTimeoutOnProgress: true, signal, onprogress });
    if (TARGET_CHANGES.has(params.name)) {
      const path = params.arguments?.path;
      send({ type: "agent-target", tool: params.name, path: typeof path === "string" ? path : null });
    }
    return result;
  });
}

const catalogs = new Map<string, Promise<readonly Tool[]>>();

/** The tools an agent sees for these families, read once from a REA that never opens a file, so it starts no Ghidra. */
function catalog(families: string): Promise<readonly Tool[]> {
  const known = catalogs.get(families);
  if (known) return known;
  const listed = listScoped(families);
  catalogs.set(families, listed);
  listed.catch(() => catalogs.delete(families));
  return listed;
}

async function listScoped(families: string): Promise<readonly Tool[]> {
  const scoped = new Client({ name: "eleven", version: "0.1.0" });
  await scoped.connect(transportFor(await config(false, families)));
  try {
    const tools: Tool[] = [];
    let cursor: string | undefined;
    do {
      const page: ListToolsResult = await scoped.listTools(cursor ? { cursor } : undefined);
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    return tools;
  } finally {
    await scoped.close();
  }
}

function serve(socket: Socket): void {
  const running = new Map<number, AbortController>();
  const reply = (message: ShareReply): void => {
    if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
  };
  const handle = async (request: ShareRequest): Promise<void> => {
    if (request.op === "cancel") {
      running.get(request.id)?.abort();
      return;
    }
    try {
      if (request.op === "list") {
        reply({ id: request.id, ok: true, result: await catalog(request.families) });
        return;
      }
      const abort = new AbortController();
      running.set(request.id, abort);
      const result = await forAgent(request.params, abort.signal, (progress) => reply({ id: request.id, progress }));
      reply({ id: request.id, ok: true, result });
    } catch (err) {
      reply({ id: request.id, ok: false, error: errorMessage(err) });
    } finally {
      running.delete(request.id);
    }
  };
  let buffer = "";
  socket.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines.filter(Boolean)) {
      const request = parseShareRequest(line);
      if (request) void handle(request);
    }
  });
  socket.on("close", () => {
    for (const abort of running.values()) abort.abort();
  });
  socket.on("error", () => undefined);
}

let sharing = false;

function share(path: string, pipe: boolean): void {
  if (sharing) return;
  sharing = true;
  if (!pipe) {
    mkdirSync(dirname(path), { recursive: true });
    rmSync(path, { force: true });
  }
  createServer(serve).listen(path);
}

port.on("message", (data: unknown) => {
  const message = TO_THREAD.safeParse(data);
  if (!message.success) return;
  switch (message.data.type) {
    case "call":
      void call(message.data);
      return;
    case "share":
      share(message.data.path, message.data.pipe);
      return;
    case "config": {
      const resolve = waitingConfigs.get(message.data.id);
      waitingConfigs.delete(message.data.id);
      resolve?.(message.data.config);
      return;
    }
  }
});
