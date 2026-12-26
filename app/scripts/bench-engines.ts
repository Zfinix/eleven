import { createHash } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { adoptLoginShell } from "../src/agents/detect";
import { chooseEngine, type EngineId } from "../src/analysis/engines";
import { cacheDir } from "../src/settings/actions";
import { prepareTarget } from "../src/engine/target";
import { adoptToolchain } from "../src/engine/toolchain";
import { loadProgram } from "../src/workbench/program";

await adoptLoginShell();
adoptToolchain();

const READS = 20;

async function treeMb(): Promise<number> {
  const out = await new Response(Bun.spawn(["ps", "-axo", "pid=,ppid=,rss="]).stdout).text();
  const rows = out.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  let total = 0;
  const walk = (pid: number): void => {
    for (const [child = 0, parent = 0, rss = 0] of rows) {
      if (parent !== pid) continue;
      total += rss;
      walk(child);
    }
  };
  const self = rows.find(([pid]) => pid === process.pid)?.[2] ?? 0;
  walk(process.pid);
  return Math.round((total + self) / 1024);
}

let peak = 0;
const sampler = setInterval(() => void treeMb().then((mb) => (peak = Math.max(peak, mb))), 200);

const engine = (process.argv[2] ?? "rizin") as EngineId;
chooseEngine(engine);
const seconds = (since: number): string => ((performance.now() - since) / 1000).toFixed(2);

for (const path of process.argv.slice(3)) {
  const target = prepareTarget(path);
  const sha = createHash("sha256").update(readFileSync(target.path)).digest("hex");
  rmSync(join(cacheDir(), sha), { recursive: true, force: true });
  peak = 0;
  const cold = performance.now();
  const program = await loadProgram(target);
  const opened = seconds(cold);
  const fns = program.functions.filter((fn) => fn.kind === "function").slice(0, READS);
  const read = performance.now();
  let lines = 0;
  for (const fn of fns) lines += (await program.code(fn.addr, "pseudo")).split("\n").length;
  console.log(JSON.stringify({ engine, file: target.name, functions: program.total, openSeconds: Number(opened), pseudoSeconds: Number(seconds(read)), pseudoLines: lines, peakTreeMb: Math.max(peak, await treeMb()) }));
}
clearInterval(sampler);
process.exit(0);
