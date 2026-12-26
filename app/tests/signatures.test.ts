import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ELEVEN_SUPPORT = mkdtempSync(join(tmpdir(), "eleven-signatures-"));

const { signatureIn } = await import("../src/engine/signatures");
const { setValue, YOU } = await import("../src/engine/edits");
const { undo } = await import("../src/engine/history");
const { loadProject, updateProject } = await import("../src/engine/project");

test("signatures: the prototype above Ghidra's function body is read as one line", () => {
  const code = ["", "/* WARNING: Unknown calling convention */", "", "undefined8", "_check_key(char *param_1,long param_2)", "", "{", "  return 0;", "}"].join("\n");
  expect(signatureIn(code)).toBe("undefined8 _check_key(char *param_1,long param_2)");
  expect(signatureIn("{\n  return;\n}")).toBeNull();
  expect(signatureIn("")).toBeNull();
});

test("signatures: a signature is kept in the project, logged, and undone like any other change", () => {
  updateProject("sig", (project) => setValue(project, "signatures", "0x1000", "int check(char *key, unsigned long length)"), YOU);
  expect(loadProject("sig").signatures.get("0x1000")).toBe("int check(char *key, unsigned long length)");
  expect(loadProject("sig").edits.at(-1)).toMatchObject({ field: "signatures", key: "0x1000", before: null });
  undo("sig");
  expect(loadProject("sig").signatures.has("0x1000")).toBe(false);
});
