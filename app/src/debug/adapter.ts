import { existsSync } from "node:fs";

import { pathSetting } from "../settings/store";
import { findOnPath } from "../agents/detect";
import { OS } from "../lib/platform";
import { runSync } from "../lib/process";

/** Ubuntu and Debian name it after the LLVM version, like lldb-dap-18. */
const LLDB_VERSIONS = [22, 21, 20, 19, 18] as const;

let xcrunFound: string | null | undefined;

/** Xcode's lldb-dap, asked of xcrun once per run since starting xcrun blocks the window. */
function viaXcrun(): string | null {
  if (xcrunFound !== undefined) return xcrunFound;
  xcrunFound = null;
  try {
    const found = runSync("xcrun", ["-f", "lldb-dap"]).trim();
    if (found && existsSync(found)) xcrunFound = found;
  } catch {
    return null;
  }
  return xcrunFound;
}

/** Where lldb-dap lives: the lldb-dap chosen in Settings (or ELEVEN_LLDB_DAP), Xcode's copy via xcrun, or one on PATH. Null when none is installed. */
export function findLldbDap(): string | null {
  const override = pathSetting("lldbDap", "ELEVEN_LLDB_DAP");
  if (override) return existsSync(override) ? override : null;
  const xcode = OS === "mac" ? viaXcrun() : null;
  if (xcode) return xcode;
  return ["lldb-dap", ...LLDB_VERSIONS.map((v) => `lldb-dap-${v}`)].map((name) => findOnPath(name)).find((found) => found !== null) ?? null;
}
