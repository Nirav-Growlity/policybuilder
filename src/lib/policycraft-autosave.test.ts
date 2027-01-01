import assert from "node:assert/strict";
import test from "node:test";
import { createDraftAutosave } from "./policycraft-autosave";

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("serializes a slow save and coalesces the latest pending draft", async () => {
  const autosave = createDraftAutosave<string>(0);
  const calls: string[] = [];
  let lockVersion = 1;
  let releaseFirst!: () => void;
  const firstSave = new Promise<void>((resolve) => { releaseFirst = resolve; });

  const save = async (payload: string) => {
    calls.push(`${payload}:${lockVersion}`);
    if (payload === "first") await firstSave;
    lockVersion += 1;
  };

  autosave.schedule("first", save);
  await wait(5);
  autosave.schedule("second", save);
  await wait(5);

  assert.deepEqual(calls, ["first:1"]);
  releaseFirst();
  await wait(5);

  assert.deepEqual(calls, ["first:1", "second:2"]);
  autosave.cancel();
});

test("does not replay queued changes after a failed save", async () => {
  const autosave = createDraftAutosave<string>(0);
  const calls: string[] = [];
  let releaseFirst!: () => void;
  const firstSave = new Promise<void>((resolve) => { releaseFirst = resolve; });

  const save = async (payload: string) => {
    calls.push(payload);
    if (payload === "first") {
      await firstSave;
      throw new Error("conflict");
    }
  };

  autosave.schedule("first", save);
  await wait(5);
  autosave.schedule("second", save);
  releaseFirst();
  await wait(5);

  assert.deepEqual(calls, ["first"]);
  autosave.cancel();
});

test("flush writes the latest pending state immediately and waits for completion", async () => {
  const autosave = createDraftAutosave<string>(60_000);
  const calls: string[] = [];
  let release!: () => void;
  const saving = new Promise<void>((resolve) => { release = resolve; });
  const save = async (payload: string) => {
    calls.push(payload);
    await saving;
  };

  autosave.schedule("stale", save);
  autosave.schedule("latest", save);
  let flushed = false;
  const flush = autosave.flush().then(() => { flushed = true; });
  await wait(0);
  assert.deepEqual(calls, ["latest"]);
  assert.equal(flushed, false);

  release();
  await flush;
  assert.equal(flushed, true);
  autosave.cancel();
});

test("flush rejects a failed save instead of allowing navigation as if it succeeded", async () => {
  const autosave = createDraftAutosave<string>(60_000);
  autosave.schedule("draft", async () => { throw new Error("offline"); });
  await assert.rejects(autosave.flush(), /offline/);
  autosave.cancel();
});

test("saving now ends with its own change, while the draft goes on changing", async () => {
  const autosave = createDraftAutosave<number>(10_000);
  const stored: number[] = [];
  let latest = 0;
  // Every save finds a newer draft waiting, as when the AI is writing.
  const save = async (payload: number) => {
    if (latest < 50) autosave.schedule(latest += 1, save);
    await wait(1);
    stored.push(payload);
  };
  autosave.schedule(latest, save);
  await autosave.saveNow(latest = 1, save);
  assert.ok(stored.at(-1)! >= 1, "what was there when Save was pressed is stored");
  assert.ok(stored.length < 5, "and Save did not wait for the rest");
  autosave.cancel();
});

test("saving now waits its turn behind a running save and stores the newest draft", async () => {
  const autosave = createDraftAutosave<string>(10_000);
  const stored: string[] = [];
  const save = async (payload: string) => { await wait(5); stored.push(payload); };
  const first = autosave.saveNow("first", save);
  const second = autosave.saveNow("second", save);
  const third = autosave.saveNow("third", save);
  await first;
  assert.deepEqual(stored, ["first"]);
  await Promise.all([second, third]);
  assert.deepEqual(stored, ["first", "third"]);
});

test("saving now says when it failed or when the draft was closed", async () => {
  const autosave = createDraftAutosave<string>(10_000);
  const fail = async () => { await wait(2); throw new Error("offline"); };
  const both = [autosave.saveNow("a", fail), autosave.saveNow("b", fail)];
  for (const outcome of await Promise.allSettled(both)) assert.equal(outcome.status, "rejected");
  await autosave.saveNow("c", async () => undefined);
  await autosave.flush();
  const slow = autosave.saveNow("d", () => wait(5) as Promise<void>);
  const late = autosave.saveNow("e", async () => undefined);
  const turnedAway = assert.rejects(late, /closed/);
  autosave.cancel();
  await slow;
  await turnedAway;
  await assert.rejects(autosave.saveNow("f", async () => undefined), /closed/);
});
