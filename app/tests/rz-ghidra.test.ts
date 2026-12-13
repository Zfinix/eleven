import "./fixtures/isolate";
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { rizinDecompiles } from "../src/analysis/engines";
import { rizinFunctions, rizinPseudocode } from "../src/engine/rizin";
import { decompilerSetup, rizinHasDecompiler, shipsDecompiler } from "../src/engine/rzGhidra";

const BUILT = join(import.meta.dir, "..", "build", "rizin", "bin", "rizin");

test("rz-ghidra: a rizin with the plugin beside it decompiles and points rz-ghidra at its Sleigh specs", () => {
  const root = mkdtempSync(join(tmpdir(), "eleven-rzg-"));
  const program = join(root, "bin", "rizin");
  const plugins = join(root, "lib", "rizin", "plugins");
  mkdirSync(join(root, "bin"), { recursive: true });
  mkdirSync(join(plugins, "rz_ghidra_sleigh"), { recursive: true });
  writeFileSync(program, "");
  expect(shipsDecompiler(program)).toBe(false);
  writeFileSync(join(plugins, "core_ghidra.dylib"), "");
  expect(shipsDecompiler(program)).toBe(true);
  expect(rizinHasDecompiler(program)).toBe(true);
  expect(decompilerSetup(program)).toEqual([`e ghidra.sleighhome=${join(plugins, "rz_ghidra_sleigh")}`]);
  expect(decompilerSetup("rizin")).toEqual([]);
});

test.skipIf(!existsSync(BUILT))("rz-ghidra: the rizin Eleven ships shows Ghidra's pseudocode on its own", async () => {
  process.env.ELEVEN_RIZIN = BUILT;
  expect(rizinDecompiles()).toBe(true);
  const binary = join(mkdtempSync(join(tmpdir(), "eleven-rzg-")), "plain");
  await Bun.spawn(["cc", "-O0", "-o", binary, join(import.meta.dir, "fixtures", "crackmes", "plain.c")]).exited;
  const main = (await rizinFunctions(binary)).find((fn) => /(^|\.)(_?main|entry0)$/.test(fn.name));
  if (!main) throw new Error("no main");
  const pseudo = await rizinPseudocode(binary, main.addr);
  expect(pseudo).toMatch(/\w+\s*\([^)]*\)\s*\{[\s\S]*\}/);
  expect(pseudo).not.toMatch(/No Sleigh Home|No languages available/);
}, 120_000);
