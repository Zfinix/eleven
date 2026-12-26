/** The prototype a decompiler printed above a function's body, on one line; null when the code has none. */
export function signatureIn(code: string): string | null {
  const head: string[] = [];
  for (const raw of code.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("{")) break;
    if (!line || line.startsWith("//") || line.startsWith("/*") || line.startsWith("*")) continue;
    head.push(line);
  }
  const signature = head.join(" ").replace(/\s+/g, " ").trim();
  return signature.includes("(") ? signature : null;
}
