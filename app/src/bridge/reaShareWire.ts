import type { CallToolRequest, Progress } from "@modelcontextprotocol/sdk/types.js";

import { isRecord } from "../lib/guards";

export type ShareBody = { readonly op: "list"; readonly families: string } | { readonly op: "call"; readonly params: CallToolRequest["params"] } | { readonly op: "cancel" };

export type ShareRequest = ShareBody & { readonly id: number };

export type ShareReply =
  | { readonly id: number; readonly progress: Progress }
  | { readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly id: number; readonly ok: false; readonly error: string };

export function parseShareRequest(line: string): ShareRequest | null {
  const value: unknown = JSON.parse(line);
  if (!isRecord(value) || typeof value.id !== "number") return null;
  if (value.op === "list" && typeof value.families === "string") return { id: value.id, op: "list", families: value.families };
  if (value.op === "cancel") return { id: value.id, op: "cancel" };
  if (value.op === "call" && isRecord(value.params) && typeof value.params.name === "string") {
    const args = isRecord(value.params.arguments) ? value.params.arguments : undefined;
    return { id: value.id, op: "call", params: { name: value.params.name, ...(args ? { arguments: args } : {}) } };
  }
  return null;
}
