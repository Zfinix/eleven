import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

import * as jsc from "bun:jsc";

import { isRecord, stringField } from "./guards";
import { FROM_SOURCE } from "./platform";
import { supportPath } from "./support";

const TICK_MS = 20;
const LAG_MS = 50;
const HOT_FRAMES = 5;
const LOG_LIMIT = 2_000_000;
const APP_ROOT = join(import.meta.dir, "..", "..");

/** One place the main thread was seen running during a lag, and its share of the samples. */
export type HotFrame = { readonly where: string; readonly share: number };

/** A moment the window could not draw: when it started, how long it lasted, and what held the thread. */
export type Lag = { readonly at: number; readonly ms: number; readonly hot: readonly HotFrame[] };

/** How long a timer tick ran past its interval, which is how long the main thread was busy. */
export function lateBy(gap: number, interval: number = TICK_MS): number {
  return Math.max(0, gap - interval);
}

type Frame = { readonly name: string; readonly file: string | null; readonly line: number };

function frameOf(raw: unknown): Frame {
  const line = isRecord(raw) && typeof raw.line === "number" && raw.line < 4_294_967_295 ? raw.line : 0;
  return { name: stringField(raw, "name") || "(anonymous)", file: stringField(raw, "sourceURL") ?? null, line };
}

function placeOf(frame: Frame, root: string): string {
  if (!frame.file) return frame.name;
  const file = frame.file.startsWith(root) ? relative(root, frame.file) : frame.file;
  return `${frame.name} (${file}:${frame.line})`;
}

/** Where a sample was: the innermost frame in Eleven's own code, with the native call it was inside, if any. */
function whereOf(frames: readonly Frame[], root: string): string {
  const source = join(root, "src");
  const own = frames.find((frame) => frame.file?.startsWith(source)) ?? frames.find((frame) => frame.file) ?? frames[0];
  if (!own) return "(idle)";
  const top = frames[0];
  const native = top && !top.file && top !== own ? `${top.name} in ` : "";
  return `${native}${placeOf(own, root)}`;
}

/** The places that held the thread in JSC's sampling profiler output, most samples first. */
export function hotFrames(samples: unknown, root: string = APP_ROOT): readonly HotFrame[] {
  const traces = isRecord(samples) && Array.isArray(samples.traces) ? samples.traces : [];
  const counts = new Map<string, number>();
  for (const trace of traces) {
    const frames = isRecord(trace) && Array.isArray(trace.frames) ? trace.frames.map(frameOf) : [];
    const where = whereOf(frames, root);
    counts.set(where, (counts.get(where) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, HOT_FRAMES)
    .map(([where, count]) => ({ where, share: Math.round((count / traces.length) * 100) / 100 }));
}

export function describeLag(lag: Lag): string {
  const hot = lag.hot.map((frame) => `${frame.where} ${Math.round(frame.share * 100)}%`).join(", ");
  return `Eleven couldn't draw for ${lag.ms} ms${hot ? `: ${hot}` : ""}`;
}

async function sizeOf(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

async function record(lag: Lag, log: string): Promise<void> {
  try {
    await mkdir(dirname(log), { recursive: true });
    if ((await sizeOf(log)) > LOG_LIMIT) await rename(log, `${log}.old`);
    await appendFile(log, `${JSON.stringify(lag)}\n`);
  } catch {}
}

/** The samples taken since the last call. Bun has it at run time but its types leave it out. */
export function drainSamples(): unknown {
  const drain: unknown = Reflect.get(jsc, "samplingProfilerStackTraces");
  return typeof drain === "function" ? drain() : null;
}


/**
 * Watches for moments the main thread is too busy to draw and writes each to lag.jsonl in the support folder.
 * Running from source (or with ELEVEN_LAG=1) it also samples stacks, about 3% of busy time, to name the cause.
 */
/** Kept on globalThis because a hot reload runs this module again and would start a second recorder. */
const RECORDER = Symbol.for("eleven.lagRecorder");

export function startLagRecorder(): void {
  if (Reflect.has(globalThis, RECORDER) || process.env.ELEVEN_LAG === "0") return;
  Reflect.set(globalThis, RECORDER, true);
  const stacks = FROM_SOURCE || process.env.ELEVEN_LAG === "1";
  if (stacks) jsc.startSamplingProfiler();
  const log = supportPath("lag.jsonl");
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    const ms = lateBy(now - last);
    last = now;
    const samples = stacks ? drainSamples() : null;
    if (ms < LAG_MS) return;
    const lag: Lag = { at: Date.now() - Math.round(ms), ms: Math.round(ms), hot: stacks ? hotFrames(samples) : [] };
    if (FROM_SOURCE) console.warn(describeLag(lag));
    void record(lag, log);
  }, TICK_MS);
  timer.unref();
}
