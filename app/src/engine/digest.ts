import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { cacheRoot } from "../lib/platform";
import { readOr } from "../lib/schema";

const FILE = join(cacheRoot(), "digests.json");
const KEEP = 400;
const SAVED = z.record(z.string(), z.string());

let memo: Map<string, string> | null = null;

function saved(): Map<string, string> {
  if (!memo) {
    try {
      memo = new Map(Object.entries(readOr(SAVED, JSON.parse(readFileSync(FILE, "utf8")), {})));
    } catch {
      memo = new Map();
    }
  }
  return memo;
}

function save(known: Map<string, string>): void {
  try {
    mkdirSync(dirname(FILE), { recursive: true });
    writeFileSync(FILE, JSON.stringify(Object.fromEntries([...known].slice(-KEEP))));
  } catch {
    return;
  }
}

/** A file's SHA-256, kept on disk by path, size and change time so reopening a big binary doesn't read it all again. */
export function fileDigest(path: string): string {
  const { size, mtimeMs } = statSync(path);
  const key = `${path}:${size}:${mtimeMs}`;
  const known = saved();
  const found = known.get(key);
  if (found) return found;
  const digest = createHash("sha256").update(readFileSync(path)).digest("hex");
  known.delete(key);
  known.set(key, digest);
  save(known);
  return digest;
}
