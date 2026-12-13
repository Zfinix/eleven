import { OS } from "../lib/platform";
import { start } from "../lib/process";

/** Feeds names through a demangler one per line, keeping a name as it was when the tool is missing or skips it. */
function pipeThrough(command: string, args: readonly string[], names: readonly string[]): Promise<readonly string[]> {
  return new Promise((resolve) => {
    const proc = start(command, args);
    let out = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      out += chunk;
    });
    proc.stderr.resume();
    proc.on("error", () => resolve(names));
    proc.on("close", (code) => {
      const lines = out.split("\n");
      resolve(code === 0 && lines.length >= names.length ? names.map((name, ix) => lines[ix] || name) : names);
    });
    proc.stdin.on("error", () => undefined);
    proc.stdin.end(`${names.join("\n")}\n`);
  });
}

const CPP = /^_{1,2}Z/;
const SWIFT = /^_?\$s|^_?\$S|^_T0/;

/** Readable C++ and Swift names, demangled in one batch per language: rizin's own demangler takes minutes on large C++ binaries. */
export async function demangleNames(names: readonly string[]): Promise<readonly string[]> {
  const cpp = names.flatMap((name, ix) => (CPP.test(name) ? [ix] : []));
  const swift = OS === "mac" ? names.flatMap((name, ix) => (SWIFT.test(name) ? [ix] : [])) : [];
  const [cppOut, swiftOut] = await Promise.all([
    cpp.length > 0 ? pipeThrough("c++filt", ["-n"], cpp.map((ix) => (names[ix] ?? "").replace(/^__Z/, "_Z"))) : Promise.resolve([]),
    swift.length > 0 ? pipeThrough("xcrun", ["swift-demangle", "--simplified", "--compact"], swift.map((ix) => names[ix] ?? "")) : Promise.resolve([]),
  ]);
  const out = [...names];
  cpp.forEach((ix, n) => {
    out[ix] = cppOut[n] ?? out[ix] ?? "";
  });
  swift.forEach((ix, n) => {
    out[ix] = swiftOut[n] ?? out[ix] ?? "";
  });
  return out;
}
