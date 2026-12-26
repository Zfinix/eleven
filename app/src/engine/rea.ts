import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";

import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { readCachedText } from "../agents/launch";
import { errorMessage, isRecord, recordField, stringField } from "../lib/guards";
import { FROM_SOURCE } from "../lib/platform";
import { type Lane } from "../lib/serial";
import { cacheDir } from "../settings/actions";
import { currentSettings, pathSetting, type Settings } from "../settings/store";
import { hasObjcMessages } from "./binaryInfo";
import { idaRegistration } from "./ida";
import { nodeCommand } from "./toolchain";
import { activeProvider } from "../analysis/engines";
import type { CodeType } from "./codeTypes";
import { FROM_THREAD, type ReaConfig, type ToThread } from "./reaThreadWire";


const TIME_LIMITS: Readonly<Record<Settings["ghidraTimeout"], number>> = { "30 minutes": 30 * 60_000, "2 hours": 2 * 3_600_000, "6 hours": 6 * 3_600_000, "12 hours": 12 * 3_600_000 };
const RESPONSE_GRACE_MS = 5 * 60_000;
const MAX_TIMER_MS = 2_147_483_647 - RESPONSE_GRACE_MS;

/** How long REA lets Ghidra import and analyze a file: Settings → Analysis, or a valid REA_GHIDRA_STARTUP_TIMEOUT_MS. */
export function ghidraStartupMs(s: Settings = currentSettings()): number {
  const override = Number(process.env.REA_GHIDRA_STARTUP_TIMEOUT_MS);
  return Number.isSafeInteger(override) && override > 0 && override <= MAX_TIMER_MS ? override : TIME_LIMITS[s.ghidraTimeout];
}

/** Callers wait a little longer than Ghidra's own deadline, so its timeout error reaches them; progress keeps the call alive. */
export function reaCallOptions(s: Settings = currentSettings()): { readonly timeout: number; readonly resetTimeoutOnProgress: true } {
  return { timeout: ghidraStartupMs(s) + RESPONSE_GRACE_MS, resetTimeoutOnProgress: true };
}

const TIMEOUT_CODES: ReadonlySet<string> = new Set(["timeout", "provider_timeout"]);

/** A failed REA tool call, with REA's error code so callers can tell a timeout from a broken engine. */
export class ReaError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

export type OpenProblem = { readonly raw: string; readonly advice: string };

/** What to tell someone whose file didn't open, from the error that stopped it. */
export function openProblem(err: unknown): OpenProblem {
  const raw = errorMessage(err);
  if (!(err instanceof ReaError)) return { raw, advice: "Check that REA and Ghidra are installed in Setup, then open it again." };
  if (TIMEOUT_CODES.has(err.code)) return { raw, advice: "Ghidra ran out of time analyzing it. Pick a longer Analysis time limit in Settings, restart Eleven and open it again. For a big Swift app, turning off Demangle Swift names also helps." };
  return { raw, advice: "Ghidra couldn't finish reading it. The details below say what stopped it." };
}

export type CodeView = "pseudocode" | "assembly";

/** A project's C types as Ghidra needs them on reopening: every declaration, then each placement with the declaration it places. */
export type SavedCTypes = { readonly declarations: readonly string[]; readonly placements: readonly (readonly [string, string])[] };

export type Opened = { readonly path: string; readonly sha256: string; readonly format: string; readonly architecture: string };

/** How to start REA: the bundled Node when Eleven ships one, otherwise the user's. */
export function reaLaunch(): { readonly command: string; readonly args: readonly string[] } {
  const rea = pathSetting("reaPath", "ELEVEN_REA") ?? "rea";
  return /\.m?js$/.test(rea) ? { command: nodeCommand(), args: [rea, "mcp"] } : { command: rea, args: ["mcp"] };
}

const STEP: Readonly<Record<string, string>> = {
  open_binary: "Opening the file",
  ghidra_startup: "Ghidra is analyzing the code",
  list_procedures: "Listing functions",
  list_strings: "Reading strings",
  list_segments: "Reading segments",
};

const stepListeners = new Set<(step: string) => void>();

/** Plain words for REA's "phase: message" progress, or null for phases nobody needs to see. */
export function stepOf(message: string): string | null {
  return STEP[message.split(":", 1)[0] ?? ""] ?? null;
}

/** Calls back with each step REA reports, such as Ghidra analyzing or functions being listed. */
export function onReaStep(listener: (step: string) => void): () => void {
  stepListeners.add(listener);
  return () => stepListeners.delete(listener);
}

function reportStep(message: string | undefined): void {
  const step = message ? stepOf(message) : null;
  if (step) for (const listener of stepListeners) listener(step);
}

function plainEnv(objc: boolean): Record<string, string> {
  return { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), ...reaEnv(currentSettings(), objc) };
}

const MAXMEM: Readonly<Record<Settings["ghidraMemory"], string | null>> = { Automatic: null, "2 GB": "2G", "4 GB": "4G", "8 GB": "8G", "16 GB": "16G", "32 GB": "32G", "64 GB": "64G" };

/** How long Ghidra may decompile one function, so a single huge one can't stall a whole export. */
const DECOMPILE_SECONDS = 30;

/** Ghidra only has this analyzer for Objective-C Mach-O files, and naming one a file lacks stops the open. */
const OBJC_MESSAGES = "Objective-C Message Analyzer";
const OBJC_REFUSED = `Unknown Ghidra analyzer for this program: ${OBJC_MESSAGES}`;

/** Engine knobs from Settings → Analysis, as the environment REA reads when it starts Ghidra or jadx. `objc` says the file has Objective-C messages. */
export function reaEnv(s: Settings = currentSettings(), objc = false): Record<string, string> {
  const memory = MAXMEM[s.ghidraMemory];
  const inherited = (process.env.REA_GHIDRA_DISABLED_ANALYZERS ?? "").split(",").map((name) => name.trim()).filter(Boolean);
  const disabled = [...new Set([...inherited, ...(s.rebuildSwitches ? [] : ["Decompiler Switch Analysis"]), ...(s.swiftNames ? [] : ["Demangler Swift"]), ...(objc && !s.objcCalls ? [OBJC_MESSAGES] : [])])];
  const analyzed = join(s.cacheDir || cacheDir(), "ghidra-analysis");
  const ida = idaRegistration();
  return {
    REA_GHIDRA_STARTUP_TIMEOUT_MS: String(ghidraStartupMs(s)),
    REA_JADX_OPERATION_TIMEOUT_MS: String(ghidraStartupMs(s)),
    REA_GHIDRA_DECOMPILE_TIMEOUT_SECONDS: String(DECOMPILE_SECONDS),
    ...(isAbsolute(analyzed) ? { REA_GHIDRA_ANALYSIS_CACHE: analyzed } : {}),
    ...(memory ? { GHIDRA_MAXMEM: memory } : {}),
    ...(disabled.length > 0 ? { REA_GHIDRA_DISABLED_ANALYZERS: disabled.join(",") } : {}),
    ...(ida ? { REA_IDA_MCP_CONFIG: ida } : {}),
  };
}

export function reaTransport(objc = false): StdioClientTransport {
  const { command, args } = reaLaunch();
  return new StdioClientTransport({ command, args: [...args], env: plainEnv(objc), stderr: "ignore" });
}

function parseOpened(path: string, reply: unknown): Opened {
  const result = recordField(reply, "result");
  const sha256 = stringField(result, "sha256");
  if (!sha256) throw new Error("REA opened the file but didn't say what it was.");
  return { path, sha256, format: stringField(result, "format") ?? "", architecture: stringField(result, "architecture") ?? "" };
}

function cacheFile(target: Opened, procedure: string, view: CodeView): string {
  const name = procedure.replace(/[:/]/g, "_");
  return join(cacheDir(), target.sha256, "ghidra", view, `${name}.${view === "pseudocode" ? "c" : "s"}`);
}

/** Eleven's own REA session for the code canvas, separate from the agent's. */
type Session = { readonly path: string; readonly provider: string; readonly opened: Promise<Opened> };

/** How the REA thread starts REA, worked out here because Settings live in the window. `families` scopes an agent's tool list. */
function threadConfig(objc: boolean, families: string | null): ReaConfig {
  const { command, args } = reaLaunch();
  const scoped = families ? { REA_MCP_TOOL_FAMILIES: families, REA_MCP_OUTPUT_SCHEMA_PROFILE: "compact" } : {};
  return { command, args: [...args], env: { ...plainEnv(objc), ...scoped }, timeout: reaCallOptions().timeout };
}

type Waiting = { readonly resolve: (json: string) => void; readonly reject: (err: Error) => void };

type ThreadEvents = { readonly closed: () => void; readonly agentTarget: (tool: string, path: string | null) => void };

/**
 * REA's process, its call queue and the agents' socket live on a worker thread, so agent traffic and big replies never hold up drawing.
 * The worker is never stopped: a Bun thread that exits can crash the app (see the wqthread crash notes).
 */
class ReaThread {
  private worker: Worker | null = null;
  private readonly waiting = new Map<number, Waiting>();
  private nextId = 1;

  constructor(private readonly events: ThreadEvents) {}

  /** A tool call's structured result, as JSON. */
  call(name: string, args: Record<string, unknown>, lane: Lane, objc: boolean): Promise<string> {
    const id = this.nextId++;
    const done = new Promise<string>((resolve, reject) => this.waiting.set(id, { resolve, reject }));
    this.post({ type: "call", id, name, args, lane, objc });
    this.hold();
    return done;
  }

  share(path: string, pipe: boolean): void {
    this.post({ type: "share", path, pipe });
  }

  private post(message: ToThread): void {
    this.start().postMessage(message);
  }

  private start(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(FROM_SOURCE ? join(import.meta.dir, "reaThread.ts") : "./engine/reaThread.ts", { ref: false });
    worker.addEventListener("message", (event) => this.receive(event.data));
    worker.addEventListener("error", (event) => this.failAll(new Error(`REA's thread stopped: ${event.message}`)));
    this.worker = worker;
    return worker;
  }

  private failAll(err: Error): void {
    for (const waiting of this.waiting.values()) waiting.reject(err);
    this.waiting.clear();
    this.hold();
  }

  private settle(id: number): Waiting | undefined {
    const waiting = this.waiting.get(id);
    this.waiting.delete(id);
    this.hold();
    return waiting;
  }

  /** Keeps the process alive while a call is waiting, as REA's pipe did. Bun has ref/unref but the DOM Worker type leaves them out. */
  private hold(): void {
    const toggle: unknown = this.worker ? Reflect.get(this.worker, this.waiting.size > 0 ? "ref" : "unref") : null;
    if (typeof toggle === "function") Reflect.apply(toggle, this.worker, []);
  }

  private receive(data: unknown): void {
    const parsed = FROM_THREAD.safeParse(data);
    if (!parsed.success) return;
    const message = parsed.data;
    switch (message.type) {
      case "done":
        this.settle(message.id)?.resolve(message.json);
        return;
      case "failed":
        this.settle(message.id)?.reject(message.code === null ? new Error(message.message) : new ReaError(message.message, message.code));
        return;
      case "step":
        reportStep(message.message);
        return;
      case "closed":
        this.events.closed();
        return;
      case "agent-target":
        this.events.agentTarget(message.tool, message.path);
        return;
      case "need-config":
        this.post({ type: "config", id: message.id, config: threadConfig(message.objc, message.families) });
        return;
    }
  }
}

const TARGET_CHANGES: ReadonlySet<string> = new Set(["open_binary", "close_binary", "set_current_document"]);

class Rea {
  /** Whether REA should skip Ghidra's Objective-C analyzer; the thread restarts REA when this changes. */
  private objc = false;
  /** Shared by every caller, so concurrent requests on one file import it once instead of once each. */
  private session: Session | null = null;
  private readonly thread = new ReaThread({
    closed: () => {
      this.session = null;
    },
    agentTarget: (tool, path) => {
      if (this.movedBy(tool, path)) this.session = null;
    },
  });
  private readonly replays = new Map<string, () => readonly (readonly [string, CodeType])[]>();
  private readonly cReplays = new Map<string, () => SavedCTypes>();
  private readonly signatureReplays = new Map<string, () => readonly (readonly [string, string])[]>();

  private async call(name: string, args: Record<string, unknown>, lane: Lane = "now"): Promise<unknown> {
    const reply: unknown = JSON.parse(await this.thread.call(name, args, lane, this.objc));
    return reply;
  }

  /** Lets agents' REA proxies reach this REA over a socket at `path`; the REA thread serves it. */
  share(path: string, pipe: boolean): void {
    this.thread.share(path, pipe);
  }

  /** Opens the file unless it is already open, or being opened, with the chosen engine. */
  async open(path: string): Promise<Opened> {
    const provider = activeProvider();
    if (!provider) throw new Error("No analysis engine is on. Turn one on in Settings → Analysis.");
    const current = this.session;
    if (current && current.path === path && current.provider === provider) return current.opened;
    const opened = this.openBinary(path, provider);
    const session = { path, provider, opened };
    this.session = session;
    try {
      return await opened;
    } catch (err) {
      if (this.session === session) this.session = null;
      throw err;
    }
  }

  private async openBinary(path: string, provider: string): Promise<Opened> {
    this.objc = provider === "ghidra" && !currentSettings().objcCalls && (await hasObjcMessages(path));
    try {
      return await this.openAndReplay(path, provider);
    } catch (err) {
      if (!this.objc || !errorMessage(err).includes(OBJC_REFUSED)) throw err;
      this.objc = false;
      return this.openAndReplay(path, provider);
    }
  }

  /** The first query is where Ghidra's import fails, so it runs here, where a refused analyzer can still be retried. */
  private async openAndReplay(path: string, provider: string): Promise<Opened> {
    const opened = parseOpened(path, await this.call("open_binary", { path, provider_id: provider }));
    await this.call("list_segments", {});
    for (const [address, type] of this.replays.get(path)?.() ?? []) {
      await this.call("set_code_type", { address, type }).catch(() => undefined);
    }
    const saved = this.cReplays.get(path)?.();
    for (const declaration of saved?.declarations ?? []) await this.call("define_c_type", { declaration }).catch(() => undefined);
    for (const [address, declaration] of saved?.placements ?? []) await this.call("define_c_type", { declaration, address }).catch(() => undefined);
    for (const [procedure, signature] of this.signatureReplays.get(path)?.() ?? []) await this.call("annotate_native_function", { procedure, signature }).catch(() => undefined);
    return opened;
  }

  /** What to mark again each time Ghidra opens the file, since a fresh session starts from its own analysis. */
  replayOn(path: string, saved: () => readonly (readonly [string, CodeType])[]): void {
    this.replays.set(path, saved);
  }

  /** The C types to add again each time Ghidra opens the file, and where to place them. */
  replayCTypesOn(path: string, saved: () => SavedCTypes): void {
    this.cReplays.set(path, saved);
  }

  /** The function signatures to set again each time Ghidra opens the file, after the C types they may use. */
  replaySignaturesOn(path: string, saved: () => readonly (readonly [string, string])[]): void {
    this.signatureReplays.set(path, saved);
  }

  /** Gives the function at `procedure` a C prototype, or Ghidra's own back when `signature` is null, by reopening the file without it. */
  async setSignature(path: string, procedure: string, signature: string | null): Promise<void> {
    await this.ensureOpen(path);
    if (signature) {
      await this.call("annotate_native_function", { procedure, signature });
      return;
    }
    await this.call("close_binary", {}).catch(() => undefined);
    this.session = null;
    await this.ensureOpen(path);
  }

  /** Adds a C declaration to the program's types, and reads the bytes at `address` as it when one is given. */
  async defineCType(path: string, declaration: string, address: string | null): Promise<void> {
    await this.ensureOpen(path);
    await this.call("define_c_type", address ? { declaration, address } : { declaration });
  }

  /** Marks the bytes at an address as a type, or reads them as code again when `type` is null. */
  async retype(path: string, address: string, type: CodeType | null): Promise<void> {
    await this.ensureOpen(path);
    if (type) {
      await this.call("set_code_type", { address, type });
      return;
    }
    await this.call("set_code_type", { address, type: "undefined" });
    await this.call("set_code_type", { address, type: "code" });
  }

  /** Whether an agent's call left REA on another file than the one Eleven opened. */
  private movedBy(tool: string, path: string | null): boolean {
    if (!TARGET_CHANGES.has(tool)) return false;
    return tool !== "open_binary" || path === null || path !== this.session?.path;
  }

  private async ensureOpen(path: string): Promise<void> {
    await this.open(path);
  }

  /** Any REA tool on a given file, returning its normalized result. Work nobody is watching goes in the `later` lane. */
  async tool(path: string, name: string, args: Record<string, unknown>, lane: Lane = "now"): Promise<unknown> {
    await this.ensureOpen(path);
    const reply = await this.call(name, args, lane);
    return isRecord(reply) ? reply.normalized_result : undefined;
  }

  async listProcedures(path: string): Promise<readonly unknown[]> {
    await this.ensureOpen(path);
    const reply = await this.call("list_procedures", {});
    const normalized = isRecord(reply) ? reply.normalized_result : undefined;
    if (!Array.isArray(normalized)) throw new Error("REA couldn't list the functions in this file.");
    return normalized;
  }

  /** Ghidra's full dossier for one function: blocks, callers, callees, references, comments. REA 6.8 sends it as the normalized result. Cached as JSON. */
  async analyze(target: Opened, procedure: string): Promise<unknown> {
    const file = join(cacheDir(), target.sha256, "ghidra", "dossier", `${procedure.replace(/[:/]/g, "_")}.json`);
    const cached = await readCachedText(file);
    if (cached !== null) return JSON.parse(cached);
    await this.ensureOpen(target.path);
    const reply = await this.call("analyze_function", { procedure, detail: "complete" });
    const value = recordField(recordField(reply, "raw_result"), "value") ?? recordField(reply, "normalized_result") ?? null;
    if (!value) throw new Error("REA didn't describe this function.");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(value));
    return value;
  }

  async code(target: Opened, procedure: string, view: CodeView): Promise<string> {
    const file = cacheFile(target, procedure, view);
    const cached = await readCachedText(file);
    if (cached !== null) return cached;
    await this.ensureOpen(target.path);
    const reply = await this.call(view === "pseudocode" ? "procedure_pseudo_code" : "procedure_assembly", { procedure });
    const normalized = isRecord(reply) ? reply.normalized_result : undefined;
    const code = (typeof normalized === "string" ? normalized : "").replace(/^\n+|\n+$/g, "");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, code);
    return code;
  }
}

/** Drops the cached assembly, pseudocode and dossiers of a file, so the next read sees a type change. */
export async function forgetCode(sha256: string): Promise<void> {
  const root = join(cacheDir(), sha256, "ghidra");
  await Promise.all(["assembly", "pseudocode", "dossier", "procedures.json", "strings.json", "segments.json"].map((name) => rm(join(root, name), { recursive: true, force: true })));
}

declare global {
  var elevenRea: Rea | undefined;
}

/** Kept on globalThis so `bun --hot` reloads reuse the running REA instead of leaking a Ghidra process each time. */
export const rea = (globalThis.elevenRea ??= new Rea());
