import { rmSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";

import { type CallToolRequest, type Progress, type Tool, ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { rea } from "../engine/rea";
import { isRecord } from "../lib/guards";
import { cacheRoot, OS } from "../lib/platform";
import type { ShareBody } from "./reaShareWire";

export const REA_SHARE_ENV = "ELEVEN_REA_SHARE";

function sharePath(): string {
  return OS === "windows" ? `\\\\.\\pipe\\eleven-rea-${process.pid}` : join(cacheRoot(), `rea-${process.pid}.sock`);
}

let sharing = false;

/** Lets every agent in this window use the window's one REA, instead of each starting its own Ghidra on the same file. */
export function startReaShare(): void {
  if (sharing) return;
  sharing = true;
  const path = sharePath();
  const pipe = OS === "windows";
  rea.share(path, pipe);
  process.env[REA_SHARE_ENV] = path;
  if (!pipe) process.on("exit", () => rmSync(path, { force: true }));
}

const TOOLS = z.array(ToolSchema);

export type SharedRea = {
  readonly list: (families: string) => Promise<readonly Tool[]>;
  readonly call: (params: CallToolRequest["params"], signal: AbortSignal, onprogress: (progress: Progress) => void) => Promise<unknown>;
  readonly close: () => void;
};

type Pending = { readonly resolve: (value: unknown) => void; readonly reject: (err: Error) => void; readonly onprogress?: (progress: Progress) => void };

/** The window's REA, reached from an agent's proxy; null when no window is listening. */
export function joinSharedRea(path: string): Promise<SharedRea | null> {
  return new Promise((settle) => {
    const socket = connect(path);
    const pending = new Map<number, Pending>();
    let nextId = 1;
    let buffer = "";
    socket.once("error", () => settle(null));
    socket.on("close", () => {
      for (const waiting of pending.values()) waiting.reject(new Error("Eleven closed while REA was working."));
      pending.clear();
    });
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines.filter(Boolean)) {
        const reply: unknown = JSON.parse(line);
        if (!isRecord(reply) || typeof reply.id !== "number") continue;
        const waiting = pending.get(reply.id);
        if (!waiting) continue;
        if (isRecord(reply.progress) && typeof reply.progress.progress === "number") {
          waiting.onprogress?.({ ...reply.progress, progress: reply.progress.progress });
          continue;
        }
        pending.delete(reply.id);
        if (reply.ok === true) waiting.resolve(reply.result);
        else waiting.reject(new Error(typeof reply.error === "string" ? reply.error : "REA couldn't do that."));
      }
    });
    const ask = (request: ShareBody, onprogress?: (progress: Progress) => void): { readonly id: number; readonly done: Promise<unknown> } => {
      const id = nextId++;
      const done = new Promise<unknown>((resolve, reject) => pending.set(id, { resolve, reject, ...(onprogress ? { onprogress } : {}) }));
      socket.write(`${JSON.stringify({ ...request, id })}\n`);
      return { id, done };
    };
    socket.once("connect", () => {
      socket.removeAllListeners("error");
      socket.on("error", () => undefined);
      settle({
        list: async (families) => {
          const tools = TOOLS.safeParse(await ask({ op: "list", families }).done);
          return tools.success ? tools.data : [];
        },
        call: (params, signal, onprogress) => {
          const { id, done } = ask({ op: "call", params }, onprogress);
          signal.addEventListener("abort", () => socket.write(`${JSON.stringify({ id, op: "cancel" })}\n`), { once: true });
          return done;
        },
        close: () => socket.end(),
      });
    });
  });
}
