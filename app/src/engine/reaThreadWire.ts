import { z } from "zod";

const LANE = z.enum(["now", "agent", "later"]);

const CONFIG = z.object({ command: z.string(), args: z.array(z.string()), env: z.record(z.string(), z.string()), timeout: z.number() });

/** How the REA thread starts REA, which the window works out from Settings when the thread asks. */
export type ReaConfig = z.infer<typeof CONFIG>;

export const TO_THREAD = z.discriminatedUnion("type", [
  z.object({ type: z.literal("call"), id: z.number(), name: z.string(), args: z.record(z.string(), z.unknown()), lane: LANE, objc: z.boolean() }),
  z.object({ type: z.literal("share"), path: z.string(), pipe: z.boolean() }),
  z.object({ type: z.literal("config"), id: z.number(), config: CONFIG }),
]);

export type ToThread = z.infer<typeof TO_THREAD>;

/** `done` carries the result as JSON, so the window parses only what it asked for, and only once. */
export const FROM_THREAD = z.discriminatedUnion("type", [
  z.object({ type: z.literal("done"), id: z.number(), json: z.string() }),
  z.object({ type: z.literal("failed"), id: z.number(), message: z.string(), code: z.string().nullable() }),
  z.object({ type: z.literal("step"), message: z.string() }),
  z.object({ type: z.literal("closed") }),
  z.object({ type: z.literal("agent-target"), tool: z.string(), path: z.string().nullable() }),
  z.object({ type: z.literal("need-config"), id: z.number(), objc: z.boolean(), families: z.string().nullable() }),
]);

export type FromThread = z.infer<typeof FROM_THREAD>;
