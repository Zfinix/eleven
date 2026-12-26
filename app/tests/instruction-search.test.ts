import { expect, test } from "bun:test";

import { instructionPage, instructionQuery } from "../src/engine/instructions";

test("instruction search: a number is a constant, one word a mnemonic, more an operand too", () => {
  expect(instructionQuery("0x5A827999")).toEqual({ scalar: "0x5a827999" });
  expect(instructionQuery("-1")).toEqual({ scalar: "-1" });
  expect(instructionQuery("cpuid")).toEqual({ mnemonic: "cpuid" });
  expect(instructionQuery("mrs  TPIDR_EL0")).toEqual({ mnemonic: "mrs", operand: "TPIDR_EL0" });
  expect(instructionQuery("   ")).toBeNull();
});

test("instruction search: REA's matches become rows with their function, and a cursor means more", () => {
  const page = instructionPage({
    matches: [
      { address: "0x100003f20", procedure: { address: "0x100003f00", name: "_main" }, mnemonic: "svc", operands: ["#0x80"], bytes: "011000d4", matched_operand: null, matched_scalar: null },
      { address: "0x100004000", procedure: null, mnemonic: "nop", operands: [], bytes: "1f2003d5", matched_operand: null, matched_scalar: null },
    ],
    next_cursor: "abc",
  });
  expect(page.hits).toEqual([
    { addr: "0x100003f20", fn: "0x100003f00", text: "svc #0x80" },
    { addr: "0x100004000", fn: null, text: "nop" },
  ]);
  expect(page.next).toBe("abc");
  expect(instructionPage({ matches: [], next_cursor: null })).toEqual({ hits: [], next: null });
});
