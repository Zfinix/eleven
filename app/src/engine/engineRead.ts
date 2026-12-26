import { activeBackend } from "../analysis/engines";
import type { Fn } from "../workbench/model";
import { binjaCode, binjaFunctions } from "./binja";
import { DALVIK, jadxProcedures, openJadx } from "./jadx";
import { loadProcedures, type Procedure } from "./procedures";
import { projectId } from "./project";
import { rea } from "./rea";
import { rizinDisassembly, rizinFunctions, rizinPseudocode } from "./rizin";
import type { Target } from "./target";

export type ReadView = "pseudocode" | "assembly";

function asProcedure(fn: Fn): Procedure {
  return { address: fn.addr, name: fn.name, kind: fn.kind === "thunk" ? "Thunk" : "Function" };
}

/** The open file's functions from the engine the window reads with, so an agent's rename on Rizin never starts Ghidra. */
export async function engineProcedures(target: Target): Promise<readonly Procedure[]> {
  const id = projectId(target);
  if (target.arch === DALVIK) return jadxProcedures(target.path, id);
  const backend = activeBackend();
  if (backend === "pipe") return (await rizinFunctions(target.path)).map(asProcedure);
  if (backend === "binja") return (await binjaFunctions(target.path)).map(asProcedure);
  return loadProcedures(target.path, id);
}

/** One function's code from the engine the window reads with. */
export async function engineCode(target: Target, fn: Procedure, view: ReadView): Promise<string> {
  const mode = view === "assembly" ? "asm" : "pseudo";
  if (target.arch === DALVIK) return (await openJadx(target.path, projectId(target))).code(fn.address, mode);
  const backend = activeBackend();
  if (backend === "pipe") {
    if (view === "assembly") return rizinDisassembly(target.path, fn.address);
    try {
      return await rizinPseudocode(target.path, fn.address);
    } catch {
      return rizinDisassembly(target.path, fn.address);
    }
  }
  if (backend === "binja") return binjaCode(target.path, fn.address, mode);
  return rea.code({ path: target.path, sha256: projectId(target), format: "", architecture: target.arch }, fn.name, view);
}
