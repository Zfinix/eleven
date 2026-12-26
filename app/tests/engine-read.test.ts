import "./fixtures/isolate";
import { beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { adoptLoginShell } from "../src/agents/detect";
import { chooseEngine, rizinDecompiles, rizinInstalled } from "../src/analysis/engines";
import { engineCode, engineProcedures } from "../src/engine/engineRead";
import { prepareTarget, type Target } from "../src/engine/target";
import { adoptToolchain } from "../src/engine/toolchain";

const native = rizinInstalled();
let target: Target;

async function javaChildren(): Promise<readonly string[]> {
  const out = await new Response(Bun.spawn(["ps", "-axo", "ppid=,comm="]).stdout).text();
  return out.split("\n").filter((line) => line.trim().startsWith(`${process.pid} `) && /java/.test(line));
}

beforeAll(async () => {
  await adoptLoginShell();
  adoptToolchain();
  const dir = mkdtempSync(join(tmpdir(), "eleven-read-"));
  const binary = join(dir, "plain");
  await Bun.spawn(["cc", "-O0", "-o", binary, join(import.meta.dir, "fixtures", "crackmes", "plain.c")]).exited;
  chooseEngine("rizin");
  target = prepareTarget(binary);
});

test.skipIf(!native)("engine read: on Rizin, functions and code come from Rizin and no Java starts", async () => {
  const procedures = await engineProcedures(target);
  const main = procedures.find((p) => /(^|\.)(_?main|entry0)$/.test(p.name));
  if (!main) throw new Error(`no main in ${procedures.map((p) => p.name).join(", ")}`);
  const asm = await engineCode(target, main, "assembly");
  expect(asm.length).toBeGreaterThan(0);
  const pseudo = await engineCode(target, main, "pseudocode");
  if (rizinDecompiles()) expect(pseudo).toMatch(/\{|\(/);
  expect(await javaChildren()).toEqual([]);
}, 120_000);
