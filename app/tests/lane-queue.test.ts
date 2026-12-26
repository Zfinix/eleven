import { expect, test } from "bun:test";

import { type Lane, LaneQueue } from "../src/lib/serial";

test("lane queue: what's on screen runs before queued agent and background work", async () => {
  const queue = new LaneQueue();
  const order: string[] = [];
  let finishFirst: () => void = () => {};
  const first = queue.run("agent", async () => {
    await new Promise<void>((resolve) => (finishFirst = resolve));
    order.push("agent 1");
  });
  const queued: readonly (readonly [Lane, string])[] = [["later", "export"], ["agent", "agent 2"], ["now", "click"], ["agent", "agent 3"], ["now", "scroll"]];
  const rest = queued.map(([lane, name]) => queue.run(lane, async () => void order.push(name)));
  finishFirst();
  await Promise.all([first, ...rest]);
  expect(order).toEqual(["agent 1", "click", "scroll", "agent 2", "agent 3", "export"]);
});

test("lane queue: a failed task still lets the next one run", async () => {
  const queue = new LaneQueue();
  const failed = queue.run("now", async () => {
    throw new Error("refused");
  });
  const next = queue.run("later", async () => "ran");
  await expect(failed).rejects.toThrow("refused");
  expect(await next).toBe("ran");
});
