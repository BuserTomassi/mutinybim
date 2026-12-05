/**
 * @jest-environment node
 *
 * The single-machine host keeps each open model in memory and writes one file
 * for it. "Saved" has to mean "in that file": an edit's author is answered,
 * and a page is told a revision is durable, only once the file holding it has
 * been written.
 *
 * Fails without the change: the file was written 750 ms after an edit, so the
 * author was answered and a second page was told the edit was durable while a
 * fresh reader of the same folder still had the model without it.
 */
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Actor, Command } from "@permitzip/bim-kernel";
import { SyncClient, type CommitOutcome, type ServerMessage, type SyncHub } from "@permitzip/bim-sync";
import { ModelStore } from "../src/models";

const sam: Actor = { id: "sam", name: "Sam", kind: "human" };
const level = (id: string, elevationMm: number): Command => ({ type: "create_level", levelId: id, name: id, elevationMm });

let dir: string;
let seq = 0;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "mutiny-model-durability-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
}

interface Page {
  readonly client: SyncClient;
  readonly outcomes: CommitOutcome[];
  readonly messages: ServerMessage[];
}

/** A page on an in-process link to a hub, as the app's socket is after sign-in. */
function page(hub: SyncHub, modelId: string): Page {
  const outcomes: CommitOutcome[] = [];
  const messages: ServerMessage[] = [];
  const id = `page-${(seq += 1)}`;
  const conn = {
    id,
    send: (data: string) => {
      messages.push(JSON.parse(data) as ServerMessage);
      client.receive(data);
    },
  };
  const client: SyncClient = new SyncClient(
    { send: (data) => void hub.handle(conn, data), close: () => hub.leave(conn) },
    sam,
    { onOutcome: (_req, outcome) => outcomes.push(outcome) },
    60_000,
    { clientSessionId: `${id}-session`, meter: null, modelId },
  );
  hub.join(conn, { actorId: sam.id, canWrite: true });
  client.opened();
  return { client, outcomes, messages };
}

function welcomeOf(p: Page): Extract<ServerMessage, { type: "welcome" }> {
  const welcome = p.messages.find((m): m is Extract<ServerMessage, { type: "welcome" }> => m.type === "welcome");
  if (!welcome) throw new Error("the page was not welcomed");
  return welcome;
}

/** What a process starting now would read from the same folder. */
async function onDisk(modelId: string): Promise<number> {
  return (await new ModelStore(dir).head(modelId)).revision;
}

/** The app's file write (a temporary file, then a rename), held until `release` and failing while `failing` is set. */
function heldWriter() {
  let open = true;
  let waiting: (() => void)[] = [];
  const state = { writes: 0, failing: false };
  return {
    state,
    hold: () => (open = false),
    release: () => {
      open = true;
      for (const go of waiting) go();
      waiting = [];
    },
    write: async (target: string, data: string): Promise<void> => {
      if (!open) await new Promise<void>((resolve) => waiting.push(resolve));
      state.writes += 1;
      if (state.failing) throw new Error("the disk is full");
      await writeFile(`${target}.tmp`, data);
      await rename(`${target}.tmp`, target);
    },
  };
}

test("an edit's author is answered only once the file has the edit, and a second page is told no more than the file has", async () => {
  const store = new ModelStore(dir);
  await store.create("m-durable-1", "blank");
  const hub = await store.hubFor("m-durable-1", null);
  if (!hub) throw new Error("no hub");
  const a = page(hub, "m-durable-1");
  await settle();

  a.client.submit(level("level-2", 3000));
  for (let i = 0; i < 200 && a.outcomes.length === 0; i++) await settle();
  expect(a.outcomes.map((o) => o.status)).toEqual(["committed"]);
  // The author has been told it is saved: a process starting now must have it.
  expect(await onDisk("m-durable-1")).toBe(1);

  const b = page(hub, "m-durable-1");
  await settle();
  const welcome = welcomeOf(b);
  expect(welcome.model.revision).toBe(1);
  expect(welcome.durableRevision).toBeLessThanOrEqual(await onDisk("m-durable-1"));
  await store.flush();
});

test("while the file write is out, others see the edit but nobody is told it is saved", async () => {
  const writer = heldWriter();
  const store = new ModelStore(dir, () => {}, writer.write);
  await store.create("m-durable-2", "blank");
  const hub = await store.hubFor("m-durable-2", null);
  if (!hub) throw new Error("no hub");
  const a = page(hub, "m-durable-2");
  await settle();

  writer.hold();
  a.client.submit(level("level-2", 3000));
  await settle();
  const b = page(hub, "m-durable-2");
  await settle();
  // The second page sees the edit, and is told it is not on disk yet.
  expect(Object.keys(welcomeOf(b).model.elements)).toContain("level-2");
  expect(welcomeOf(b).model.revision).toBe(1);
  expect(welcomeOf(b).durableRevision).toBe(0);
  expect(a.outcomes).toEqual([]);
  expect(await onDisk("m-durable-2")).toBe(0);

  // Two more edits arrive during the write: they share the next one.
  a.client.submit(level("level-3", 6000));
  a.client.submit(level("level-4", 9000));
  await settle();
  expect(a.outcomes).toEqual([]);

  writer.release();
  for (let i = 0; i < 200 && a.outcomes.length < 3; i++) await settle();
  expect(a.outcomes.map((o) => o.status)).toEqual(["committed", "committed", "committed"]);
  expect(await onDisk("m-durable-2")).toBe(3);
  expect(writer.state.writes).toBeLessThanOrEqual(2);
  await store.flush();
});

test("a write that fails is tried again; the author is answered when it lands, not before", async () => {
  const writer = heldWriter();
  const store = new ModelStore(dir, () => {}, writer.write);
  await store.create("m-durable-3", "blank");
  const hub = await store.hubFor("m-durable-3", null);
  if (!hub) throw new Error("no hub");
  const a = page(hub, "m-durable-3");
  await settle();

  const logged = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    writer.state.failing = true;
    a.client.submit(level("level-2", 3000));
    for (let i = 0; i < 200 && writer.state.writes === 0; i++) await settle();
    await settle();
    expect(writer.state.writes).toBe(1);
    expect(a.outcomes).toEqual([]);
    expect(await onDisk("m-durable-3")).toBe(0);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("saving a model failed"), expect.objectContaining({ modelId: "m-durable-3" }));

    writer.state.failing = false;
    for (let i = 0; i < 2000 && a.outcomes.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(a.outcomes.map((o) => o.status)).toEqual(["committed"]);
    expect(await onDisk("m-durable-3")).toBe(1);
  } finally {
    logged.mockRestore();
  }
  await store.flush();
});

test("an edit on a branch is answered only once the file has it", async () => {
  const writer = heldWriter();
  const store = new ModelStore(dir, () => {}, writer.write);
  await store.create("m-durable-4", "blank");
  const host = await store.host("m-durable-4");
  const branch = await host.registry.create({ baseModelId: "m-durable-4", name: "Option B", baseRevision: 0, createdBy: sam.id });
  const hub = await store.hubFor("m-durable-4", branch.modelId);
  if (!hub) throw new Error("no hub for the branch");
  const a = page(hub, branch.modelId);
  await settle();

  writer.hold();
  a.client.submit(level("level-b", 3000));
  await settle();
  expect(a.outcomes).toEqual([]);

  writer.release();
  for (let i = 0; i < 200 && a.outcomes.length === 0; i++) await settle();
  expect(a.outcomes.map((o) => o.status)).toEqual(["committed"]);

  const again = await new ModelStore(dir).host("m-durable-4");
  const reopened = await again.open(branch.modelId);
  expect(Object.keys((await reopened?.sequencer.head())?.elements ?? {})).toContain("level-b");
  await store.flush();
});

test("a deleted model's file is not written again by a page that is still connected", async () => {
  const store = new ModelStore(dir);
  await store.create("m-durable-5", "blank");
  const hub = await store.hubFor("m-durable-5", null);
  if (!hub) throw new Error("no hub");
  const a = page(hub, "m-durable-5");
  await settle();
  await store.remove("m-durable-5");

  const logged = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    a.client.submit(level("level-2", 3000));
    for (let i = 0; i < 20; i++) await settle();
    expect(a.outcomes).toEqual([]);
    await expect(new ModelStore(dir).head("m-durable-5")).rejects.toThrow();
  } finally {
    logged.mockRestore();
  }
});
