import assert from "node:assert/strict";
import test from "node:test";
import { saveBeforeBack } from "./leaving";

function setup(save: () => Promise<void>) {
  const log: string[] = [];
  const navigation = Object.assign(new EventTarget(), {
    traverseTo(key: string) {
      log.push(`went to ${key}`);
      assert.equal(back(), true, "its own Back was held again");
      return { committed: Promise.resolve(), finished: Promise.resolve() };
    },
  });
  /** Whether the browser may go on. */
  function back({ type = "traverse", sameDocument = true, cancelable = true } = {}) {
    return navigation.dispatchEvent(Object.assign(new Event("navigate", { cancelable }), { navigationType: type, destination: { key: "list", sameDocument } }));
  }
  const stop = saveBeforeBack({ navigation } as unknown as Window, { flush: () => log.push("stored"), onFailure: (cause) => log.push(`failed: ${(cause as Error).message}`), save });
  return { log, back, stop };
}
const turn = () => new Promise((resolve) => setTimeout(resolve, 60));

test("Back waits for the save and then goes there", async () => {
  let saved = () => {};
  const { log, back } = setup(() => new Promise<void>((resolve) => { saved = resolve; }));
  assert.equal(back(), false);
  assert.equal(back(), false, "a second press while saving");
  await turn();
  assert.deepEqual(log, ["stored", "stored"]);
  saved();
  await turn();
  assert.ok(log.includes("went to list"));
  assert.equal(back(), false, "it works again after coming back");
});

test("when the save fails the editor stays open and says so", async () => {
  const { log, back } = setup(() => Promise.reject(new Error("offline")));
  assert.equal(back(), false);
  await turn();
  assert.deepEqual(log, ["stored", "failed: offline"]);
});

test("other navigation only stores what is on the page", async () => {
  const { log, back, stop } = setup(() => assert.fail("nothing to wait for"));
  // Next changes the address while React is updating the page, when nothing may be stored yet.
  assert.equal(back({ type: "replace" }), true);
  assert.deepEqual(log, []);
  await turn();
  assert.deepEqual(log, ["stored"]);
  assert.equal(back({ sameDocument: false }), true);
  assert.equal(back({ cancelable: false }), true);
  assert.equal(log.length, 3);
  stop();
  assert.equal(back(), true);
  assert.equal(log.length, 3);
});

test("a browser without the Navigation API is left alone", () => {
  assert.doesNotThrow(() => saveBeforeBack({} as Window, { flush: () => undefined, onFailure: () => undefined })());
});
