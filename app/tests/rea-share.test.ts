import "./fixtures/isolate";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { adoptLoginShell } from "../src/agents/detect";
import { REA_SHARE_ENV, startReaShare } from "../src/bridge/reaShare";
import { rea } from "../src/engine/rea";
import { adoptToolchain } from "../src/engine/toolchain";
import { chooseEngine } from "../src/analysis/engines";

const dir = mkdtempSync(join(tmpdir(), "eleven-share-"));
const binary = join(dir, "plain");
let agent: Client;
let proxyPid = 0;

async function descendants(pid: number): Promise<readonly string[]> {
  const out = await new Response(Bun.spawn(["ps", "-axo", "pid=,ppid=,comm="]).stdout).text();
  const rows = out.trim().split("\n").map((line) => line.trim().split(/\s+/));
  const found: string[] = [];
  const walk = (parent: string): void => {
    for (const [child, ppid, comm] of rows) {
      if (ppid !== parent || child === undefined) continue;
      found.push(comm ?? "");
      walk(child);
    }
  };
  walk(String(pid));
  return found;
}

beforeAll(async () => {
  await adoptLoginShell();
  adoptToolchain();
  chooseEngine("ghidra");
  await Bun.spawn(["cc", "-O0", "-o", binary, join(import.meta.dir, "fixtures", "crackmes", "plain.c")]).exited;
  startReaShare();
  await rea.open(binary);
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dir, "..", "src", "main.tsx"), "--rea-mcp"], env: { ...env, REA_MCP_TOOL_FAMILIES: "direct,native,session" }, stderr: "ignore" });
  agent = new Client({ name: "rea-share-test", version: "0" });
  await agent.connect(transport);
  proxyPid = transport.pid ?? 0;
}, 600_000);

afterAll(async () => {
  await agent.close();
});

test("rea share: the window listens for agents", () => {
  expect(process.env[REA_SHARE_ENV]).toBeTruthy();
});

test("rea share: an agent sees the scoped tools, minus the ones Eleven owns", async () => {
  const names = (await agent.listTools()).tools.map((tool) => tool.name);
  expect(names).toContain("list_procedures");
  expect(names).not.toContain("set_comment");
  expect(names).not.toContain("list_electron_targets");
}, 120_000);

test("rea share: an agent reads the program the window already opened, and starts no Ghidra of its own", async () => {
  const reply = await agent.callTool({ name: "list_procedures", arguments: {} });
  expect(reply.isError).toBeFalsy();
  expect(JSON.stringify(reply.content)).toContain("main");
  const children = await descendants(proxyPid);
  expect(children.filter((comm) => /java|node/.test(comm))).toEqual([]);
}, 600_000);

test("rea share: the window still reads its file after an agent call", async () => {
  const procedures = await rea.listProcedures(binary);
  expect(procedures.length).toBeGreaterThan(0);
}, 600_000);
