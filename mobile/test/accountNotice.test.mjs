// What a member reads when the server refuses their account.
import test from "node:test";
import assert from "node:assert/strict";
import { accountNotice } from "../lib/accountNotice.ts";

const until = "2027-01-04T09:00:00.000Z";
const local = new Date(until).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const suspended = (notice) => ({ error: "This account is suspended.", code: "account_suspended", notice });

test("a suspension shows its end in the member's own time, and the reason", () => {
  assert.equal(
    accountNotice(suspended({ reason: "Harassment.", until })),
    `This account is suspended until ${local}. You can sign in again after that.\n\nReason: Harassment.`
  );
});

test("a suspension without an end or a reason says only what is known", () => {
  assert.equal(accountNotice(suspended({ reason: null, until: null })), "This account is suspended until our team lifts the suspension.");
  assert.equal(accountNotice(suspended({ reason: null, until: "soon" })), "This account is suspended until our team lifts the suspension.");
});

test("a ban has a reason and no end", () => {
  const error = "This account has been closed for breaking the community rules.";
  assert.equal(accountNotice({ error, code: "account_banned", notice: { reason: "Scam.", until: null } }), `${error}\n\nReason: Scam.`);
});

test("a closed account, or a server that sends no notice yet, keeps the server's own sentence", () => {
  assert.equal(accountNotice({ error: "This account is closed.", code: "account_closed" }), "This account is closed.");
  assert.equal(accountNotice({ error: "This account is suspended.", code: "account_suspended" }), "This account is suspended.");
});

test("any other answer is not about the account", () => {
  for (const other of [null, undefined, "x", {}, { error: "x", code: "session_revoked" }, { error: "x", code: "no_token" }]) {
    assert.equal(accountNotice(other), null);
  }
});
