import { isRecord, stringField } from "../lib/guards";

export type InstructionQuery = { readonly mnemonic?: string; readonly operand?: string; readonly scalar?: string };

export type InstructionHit = { readonly addr: string; readonly fn: string | null; readonly text: string };

export type InstructionPage = { readonly hits: readonly InstructionHit[]; readonly next: string | null };

/** What someone typed as REA's search: a number is an immediate value, `mnemonic operand` splits at the first space, one word is a mnemonic. */
export function instructionQuery(text: string): InstructionQuery | null {
  const query = text.trim();
  if (!query) return null;
  if (/^-?(0x[0-9a-f]+|\d+)$/i.test(query)) return { scalar: query.toLowerCase() };
  const space = query.indexOf(" ");
  if (space < 0) return { mnemonic: query };
  return { mnemonic: query.slice(0, space), operand: query.slice(space + 1).trim() };
}

/** The matches in REA's search_instructions result, each as its address, function and printed instruction. */
export function instructionPage(result: unknown): InstructionPage {
  const matches = isRecord(result) && Array.isArray(result.matches) ? result.matches : [];
  const hits = matches.flatMap((match): InstructionHit[] => {
    const addr = stringField(match, "address");
    if (!addr || !isRecord(match)) return [];
    const operands = Array.isArray(match.operands) ? match.operands.filter((op): op is string => typeof op === "string") : [];
    const text = [stringField(match, "mnemonic") ?? "", operands.join(", ")].filter(Boolean).join(" ");
    return [{ addr, fn: stringField(match.procedure, "address") ?? null, text }];
  });
  return { hits, next: isRecord(result) ? (stringField(result, "next_cursor") ?? null) : null };
}
