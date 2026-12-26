import { expect, test } from "bun:test";

import { startSamplingProfiler } from "bun:jsc";

import { describeLag, drainSamples, hotFrames, lateBy } from "../src/lib/lag";

const ROOT = "/repo/app";

const frame = (name: string, file?: string, line = 0): object => (file ? { name, sourceURL: `${ROOT}/${file}`, line } : { name, line: 4_294_967_295 });

test("lag: a tick that runs late measures how long the thread was busy", () => {
  expect(lateBy(20)).toBe(0);
  expect(lateBy(15)).toBe(0);
  expect(lateBy(140)).toBe(120);
});

test("lag: samples count toward Eleven's own frame, with the native call they were in", () => {
  const parse = { frames: [frame("parse"), frame("readProject", "src/engine/project.ts", 184), frame("loadProject", "src/engine/project.ts", 194)] };
  const render = { frames: [frame("reconcile", "node_modules/react/index.js", 9), frame("CodeLines", "src/components/code.tsx", 40)] };
  const hot = hotFrames({ traces: [parse, parse, parse, render] }, ROOT);
  expect(hot).toEqual([
    { where: "parse in readProject (src/engine/project.ts:184)", share: 0.75 },
    { where: "CodeLines (src/components/code.tsx:40)", share: 0.25 },
  ]);
  expect(describeLag({ at: 0, ms: 120, hot })).toBe("Eleven couldn't draw for 120 ms: parse in readProject (src/engine/project.ts:184) 75%, CodeLines (src/components/code.tsx:40) 25%");
});

function blockTheThread(ms: number): number {
  const end = performance.now() + ms;
  let n = 0;
  while (performance.now() < end) n += JSON.parse(JSON.stringify({ n })).n;
  return n;
}

test("lag: JSC's sampler names the function that blocked the thread", () => {
  startSamplingProfiler();
  drainSamples();
  blockTheThread(80);
  const hot = hotFrames(drainSamples(), import.meta.dir);
  expect(hot[0]?.where).toContain("blockTheThread (lag.test.ts:");
});
