import "./fixtures/isolate";
import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { deleteThread, listThreads, renameThread, saveThread } = await import("../src/chat/history");

const support = process.env.ELEVEN_SUPPORT ?? "";

test("chat titles come from the index, and follow saves, renames, outside edits and deletes", () => {
  saveThread({ id: "a", title: "first", target: null, project: null, messages: [{ kind: "user", text: "first", at: 1 }], updatedAt: 1 });
  saveThread({ id: "b", title: "second", target: null, project: null, messages: [], updatedAt: 2 });
  expect(existsSync(join(support, "thread-index.json"))).toBe(true);
  expect(listThreads().map((thread) => thread.title)).toEqual(["second", "first"]);
  renameThread("a", "Renamed");
  expect(listThreads().find((thread) => thread.id === "a")?.title).toBe("Renamed");
  saveThread({ id: "a", title: "first", target: null, project: null, messages: [], updatedAt: 3 });
  expect(listThreads()[0]).toEqual({ id: "a", title: "Renamed", target: null, project: null, updatedAt: 3 });
  writeFileSync(join(support, "threads", "b.json"), JSON.stringify({ id: "b", title: "edited elsewhere", target: null, project: null, messages: [], updatedAt: 9 }));
  expect(listThreads()[0]?.title).toBe("edited elsewhere");
  deleteThread("b");
  expect(listThreads().map((thread) => thread.id)).toEqual(["a"]);
});
