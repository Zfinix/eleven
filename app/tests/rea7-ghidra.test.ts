import "./fixtures/isolate";
import { beforeAll, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { adoptLoginShell } from "../src/agents/detect";
import { prepareTarget } from "../src/engine/target";
import { adoptToolchain } from "../src/engine/toolchain";
import { loadProgram } from "../src/workbench/program";

function ghidraBinary(os: string, match: (name: string) => boolean): string {
  const dir = join(process.env.GHIDRA_INSTALL_DIR ?? "", "GPL", "DemanglerGnu", "os", os);
  const file = existsSync(dir) ? readdirSync(dir).find(match) : undefined;
  if (!file) throw new Error(`no binary found in ${dir} to test with`);
  return join(dir, file);
}

beforeAll(async () => {
  await adoptLoginShell();
  adoptToolchain();
});

test("REA 7: a signature reaches the pseudocode, Ghidra's comes back, and instructions are searchable", async () => {
  const program = await loadProgram(prepareTarget(ghidraBinary("linux_x86_64", (name) => !name.includes("."))));
  const sign = program.setSignature;
  const search = program.searchInstructions;
  if (!sign || !search) throw new Error("the Ghidra engine should take signatures and search instructions");
  const fn = program.functions.find((f) => f.kind === "function" && f.name !== "entry") ?? program.functions[0];
  if (!fn) throw new Error("no function to sign");
  const before = await program.code(fn.addr, "pseudo");
  await sign(fn.addr, "long eleven_probe(char *eleven_text, unsigned int eleven_count)");
  expect(await program.code(fn.addr, "pseudo")).toContain("eleven_text");
  await sign(fn.addr, null);
  expect(await program.code(fn.addr, "pseudo")).toBe(before);
  const page = await search({ mnemonic: "call" }, null);
  expect(page.hits.length).toBeGreaterThan(0);
  expect(page.hits[0]?.text).toStartWith("CALL");
  expect(program.strings.length).toBeGreaterThan(100);
}, 900_000);
