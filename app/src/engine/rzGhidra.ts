import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

const PLUGINS = ["core_ghidra.dylib", "core_ghidra.so", "core_ghidra.dll"] as const;

function hasDecompiler(dir: string): boolean {
  return PLUGINS.some((plugin) => existsSync(join(dir, plugin)));
}

/** The plugin folder a portable rizin reads, beside its own bin folder, as Eleven.app ships it. */
function pluginsBeside(program: string): string | null {
  if (!isAbsolute(program)) return null;
  const dir = join(dirname(program), "..", "lib", "rizin", "plugins");
  return hasDecompiler(dir) ? dir : null;
}

/** The setup a rizin needs to decompile: rz-ghidra finds its Sleigh specs only through ghidra.sleighhome when it's not where it was built. */
export function decompilerSetup(program: string): readonly string[] {
  const dir = pluginsBeside(program);
  const sleigh = dir ? join(dir, "rz_ghidra_sleigh") : null;
  return sleigh && existsSync(sleigh) ? [`e ghidra.sleighhome=${sleigh.replaceAll("\\", "/")}`] : [];
}

/** Whether this rizin has rz-ghidra: beside it (Eleven.app's own), or in your or Homebrew's plugin folder. */
export function rizinHasDecompiler(program: string): boolean {
  if (pluginsBeside(program)) return true;
  return [join(homedir(), ".local", "share", "rizin", "plugins"), "/opt/homebrew/lib/rizin/plugins", "/usr/local/lib/rizin/plugins"].some(hasDecompiler);
}

/** Whether this rizin carries its own rz-ghidra, so it needs nothing from Cutter. */
export function shipsDecompiler(program: string): boolean {
  return pluginsBeside(program) !== null;
}
