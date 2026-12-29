// Pure unit tests for UPG-04 client encrypted outbox, tombstone/out-of-order merge,
// versioned E2EE edit contexts, and local decrypted message search.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import {
  enqueueEncryptedOutbox,
  markOutboxDelivered,
  mergeMessageSafely,
  selectNextDeliverable,
  updateOutboxStatus,
} from "../lib/outbox.ts";
import { searchLocalMessages } from "../lib/messageSearch.ts";
import {
  conversationKey,
  messageContext,
  messageEditContext,
  newPrivateKey,
  openText,
  parseEnvelope,
  publicKeyOf,
  sealText,
} from "../lib/e2ee/core.ts";

const rand = (n) => new Uint8Array(randomBytes(n));

test("encrypted offline outbox refuses plaintext, deduplicates client_id, and enforces per-thread FIFO order", () => {
  // Plaintext entry MUST be refused
  assert.throws(
    () =>
      enqueueEncryptedOutbox([], {
        client_id: "c-plain",
        match_id: "m1",
        sender_id: "u1",
        body: "unencrypted draft",
        encrypted: /** @type {any} */ (false),
        kind: "text",
        created_at: "2026-12-28T10:00:00Z",
        status: "pending",
      }),
    /unencrypted/i
  );

  let q = [];
  q = enqueueEncryptedOutbox(q, {
    client_id: "c1", match_id: "m1", sender_id: "u1", body: "cipher-1", encrypted: true, kind: "text",
    created_at: "2026-12-28T10:00:01Z", status: "pending",
  });
  // Duplicate client_id is ignored
  q = enqueueEncryptedOutbox(q, {
    client_id: "c1", match_id: "m1", sender_id: "u1", body: "cipher-1", encrypted: true, kind: "text",
    created_at: "2026-12-28T10:00:01Z", status: "pending",
  });
  q = enqueueEncryptedOutbox(q, {
    client_id: "c2", match_id: "m1", sender_id: "u1", body: "cipher-2", encrypted: true, kind: "text",
    created_at: "2026-12-28T10:00:02Z", status: "pending",
  });
  q = enqueueEncryptedOutbox(q, {
    client_id: "c3", match_id: "m2", sender_id: "u1", body: "cipher-3", encrypted: true, kind: "text",
    created_at: "2026-12-28T10:00:03Z", status: "pending",
  });
  assert.equal(q.length, 3);

  // FIFO: only c1 (for m1) and c3 (for m2) are selectable simultaneously; c2 waits behind c1
  const batch1 = selectNextDeliverable(q, false);
  assert.deepEqual(batch1.map((x) => x.client_id), ["c1", "c3"]);

  q = updateOutboxStatus(q, "c1", "sending");
  assert.deepEqual(selectNextDeliverable(q, false).map((x) => x.client_id), ["c3"], "c2 stays blocked while c1 is sending");

  // c1 fails -> not retried unless includeFailed=true; when retried & delivered, c2 unlocks
  q = updateOutboxStatus(q, "c1", "failed", "network timeout");
  assert.equal(selectNextDeliverable(q, false).some((x) => x.client_id === "c1"), false);
  assert.equal(selectNextDeliverable(q, true).some((x) => x.client_id === "c1"), true);

  q = markOutboxDelivered(q, "c1");
  assert.deepEqual(selectNextDeliverable(q, false).map((x) => x.client_id), ["c2", "c3"]);
});

test("mergeMessageSafely prevents stale clients from resurrecting tombstones or downgrading edit_version", () => {
  const deleted = {
    id: 42, client_id: "c-42", match_id: "m1", sender_id: "u1", body: "", encrypted: false,
    kind: "text", created_at: "2026-12-28T10:00:00Z", deleted_at: "2026-12-28T10:05:00Z", deleted_by: "u1",
  };
  const staleResurrect = {
    id: 42, client_id: "c-42", match_id: "m1", sender_id: "u1", body: "old text", encrypted: false,
    kind: "text", created_at: "2026-12-28T10:00:00Z", edit_version: 1,
  };
  const mergedDeleted = mergeMessageSafely(deleted, staleResurrect, "u1");
  assert.equal(mergedDeleted.deleted_at, "2026-12-28T10:05:00Z");
  assert.equal(mergedDeleted.body, "", "tombstone cannot be resurrected by stale copy");

  const newerEdit = {
    id: 50, client_id: "c-50", match_id: "m1", sender_id: "u1", body: "cipher-v2", encrypted: true,
    kind: "text", created_at: "2026-12-28T10:00:00Z", edit_version: 2, edited_at: "2026-12-28T10:02:00Z",
  };
  const olderEdit = {
    id: 50, client_id: "c-50", match_id: "m1", sender_id: "u1", body: "cipher-v1", encrypted: true,
    kind: "text", created_at: "2026-12-28T10:00:00Z", edit_version: 1, edited_at: "2026-12-28T10:01:00Z",
  };
  const mergedEdit = mergeMessageSafely(newerEdit, olderEdit, "u1");
  assert.equal(mergedEdit.edit_version, 2);
  assert.equal(mergedEdit.body, "cipher-v2", "out-of-order older edit cannot overwrite newer edit");
});

test("versioned E2EE edit context prevents rollback/replay between original and edited ciphertexts", () => {
  const alicePriv = newPrivateKey(rand);
  const bobPriv = newPrivateKey(rand);
  const alicePub = publicKeyOf(alicePriv);
  const bobPub = publicKeyOf(bobPriv);

  const meta = { match_id: "match_1", sender_id: "alice", kind: "text", client_id: "00000000-0000-4000-8000-000000000001" };
  const origCipher = sealText(alicePriv, bobPub, "Original hello", messageContext(meta), rand);
  const editCipher = sealText(alicePriv, bobPub, "Edited hello", messageEditContext(meta, 1), rand);

  const bobConv = conversationKey(bobPriv, alicePub);
  assert.equal(openText(bobConv, parseEnvelope(origCipher), messageContext(meta)), "Original hello");
  assert.equal(openText(bobConv, parseEnvelope(editCipher), messageEditContext(meta, 1)), "Edited hello");

  // Swapping original ciphertext into edit_version=1 MUST fail AAD authentication
  assert.throws(() => openText(bobConv, parseEnvelope(origCipher), messageEditContext(meta, 1)));
  // Swapping edit_version=1 ciphertext into edit_version=2 MUST fail AAD authentication
  assert.throws(() => openText(bobConv, parseEnvelope(editCipher), messageEditContext(meta, 2)));
});

test("searchLocalMessages searches only decrypted downloaded messages and skips tombstones & locked items", () => {
  const matches = [
    { id: "m1", user_a: "u1", user_b: "u2", created_at: "2026-12-28T00:00:00Z", expires_at: "2026-12-29T00:00:00Z", other_user: { id: "u2", name: "Ivy", photos: [] } },
  ];
  const messages = [
    { id: 1, match_id: "m1", sender_id: "u2", body: "enc-1", encrypted: true, kind: "text", created_at: "2026-12-28T10:00:00Z" },
    { id: 2, match_id: "m1", sender_id: "u2", body: "enc-locked", encrypted: true, kind: "text", created_at: "2026-12-28T10:01:00Z" },
    { id: 3, match_id: "m1", sender_id: "u1", body: "", encrypted: false, kind: "text", created_at: "2026-12-28T10:02:00Z", deleted_at: "2026-12-28T10:03:00Z" },
    { id: 4, match_id: "m1", sender_id: "u1", body: "enc-photo", encrypted: true, kind: "image", created_at: "2026-12-28T10:04:00Z" },
  ];
  const mockDecrypt = (m) => (m.body === "enc-1" ? "Let's grab specialty coffee in Colombo!" : null);

  const out = searchLocalMessages("coffee", matches, messages, mockDecrypt);
  assert.equal(out.scope, "downloaded_local_only");
  assert.equal(out.searchedMessageCount, 1);
  assert.equal(out.lockedSkippedCount, 1);
  assert.equal(out.results.length, 1);
  assert.equal(out.results[0].messageId, 1);
  assert.match(out.results[0].snippet, /coffee/i);
});
