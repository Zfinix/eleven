import "./fixtures/isolate";
import { expect, mock, test } from "bun:test";
import { createTestRoot, type TestRoot } from "@gpuix/react/testing";
import type { ReactElement } from "react";

import * as detect from "../src/agents/detect";
import * as icons from "../src/agents/icons";
import * as registry from "../src/agents/registry";
import { type Agents, useAgents } from "../src/chat/useAgents";
import { loadSettings } from "../src/settings/store";

mock.module("../src/agents/registry", () => ({
  ...registry,
  loadAgents: async (): Promise<readonly registry.AgentEntry[]> => registry.fallbackAgents(),
}));
mock.module("../src/agents/detect", () => ({
  ...detect,
  detectInstalled: async (): Promise<ReadonlyMap<string, detect.Presence>> => new Map(),
}));
mock.module("../src/agents/icons", () => ({
  ...icons,
  loadIcons: async (): Promise<ReadonlyMap<string, icons.AgentIcon>> => new Map(),
}));

let live: Agents | null = null;

function Probe(): ReactElement {
  live = useAgents();
  return <div />;
}

function renderProbe(): TestRoot {
  const root = createTestRoot({ width: 300, height: 100 });
  root.render(<Probe />);
  for (let i = 0; i < 4; i++) {
    root.renderer.dispatchNativeEvents();
    root.renderer.flush();
  }
  return root;
}

test("picking an agent in chat saves it as the default for the next launch", () => {
  const root = renderProbe();
  live?.select("commandcode");
  for (let i = 0; i < 4; i++) {
    root.renderer.dispatchNativeEvents();
    root.renderer.flush();
  }
  expect(live?.selected.id).toBe("commandcode");
  expect(loadSettings().defaultAgent).toBe("commandcode");
  root.unmount();

  const restarted = renderProbe();
  expect(live?.selected.id).toBe("commandcode");
  restarted.unmount();
});
