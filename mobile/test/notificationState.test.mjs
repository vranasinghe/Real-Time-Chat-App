// What the notification store hands to the screens. Run with `npm test` in mobile/.
import test from "node:test";
import assert from "node:assert/strict";
import { accountStateOf, bannerFor, completeAccounts, DEFAULT_NOTIFICATION_PREFS } from "../lib/notificationState.ts";

test("asking twice gives the same object, or every screen that reads it renders forever", () => {
  const byAccount = { me: { prefs: DEFAULT_NOTIFICATION_PREFS, readIds: ["a"], dismissedIds: [] } };
  for (const id of ["me", "someone-new", undefined]) assert.equal(accountStateOf(byAccount, id), accountStateOf(byAccount, id), String(id));
  assert.deepEqual(accountStateOf(byAccount, "me").readIds, ["a"]);
  assert.deepEqual(accountStateOf(byAccount, "someone-new"), { prefs: DEFAULT_NOTIFICATION_PREFS, readIds: [], dismissedIds: [] });
});

test("settings saved by an older version are completed when they load", () => {
  const loaded = completeAccounts({ me: { prefs: { quietMode: true } } });
  assert.deepEqual(loaded, { me: { prefs: { ...DEFAULT_NOTIFICATION_PREFS, quietMode: true }, readIds: [], dismissedIds: [] } });
  assert.deepEqual(completeAccounts(undefined), {});
});

test("a banner is shown only to the account it was made for", () => {
  const banner = { accountId: "ann", title: "Ben" };
  assert.equal(bannerFor(banner, "ann"), banner);
  for (const id of ["cat", undefined]) assert.equal(bannerFor(banner, id), null);
  assert.equal(bannerFor({ title: "no owner" }, undefined), null);
  assert.equal(bannerFor(null, "ann"), null);
});
