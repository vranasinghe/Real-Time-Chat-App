import test from "node:test";
import assert from "node:assert/strict";
import { keepOwnText, openersVisible } from "../lib/aiDrafts.ts";

const drafts = [{ label: "Funny", text: "F" }, { label: "Short", text: "S" }];

test("replacing the member's own bio keeps it on the list, once", () => {
  const kept = keepOwnText(drafts, " Mine ");
  assert.deepEqual(kept, [...drafts, { label: "Yours", text: "Mine" }]);
  assert.deepEqual(keepOwnText(kept, "Mine"), kept);
  assert.deepEqual(keepOwnText(kept, "F edited").map(o => o.text), ["F", "S", "Mine", "F edited"]);
});

test("an empty bio and an unchanged draft are not the member's own text", () => {
  assert.deepEqual(keepOwnText(drafts, "  "), drafts);
  assert.deepEqual(keepOwnText(drafts, "S"), drafts);
});

test("openers stay visible after others replace the picked one, and hide for the member's own text", () => {
  assert.equal(openersVisible("", ""), true);
  assert.equal(openersVisible("Tea or coffee?", "Tea or coffee?"), true);
  assert.equal(openersVisible("Tea or coffee? me", "Tea or coffee?"), false);
  assert.equal(openersVisible("Hello", ""), false);
});
