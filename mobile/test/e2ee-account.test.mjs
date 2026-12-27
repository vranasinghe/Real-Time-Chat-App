// A member's keys across devices, against a small stand-in for the server's /api/keys/me.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { openAccount, resetAccount, restoreAccount } from "../lib/e2ee/account.ts";
import { publicKeyOf } from "../lib/e2ee/core.ts";

const random = length => new Uint8Array(randomBytes(length));
const publicKeys = record => record.keys.map(publicKeyOf);

function newServer() {
  const server = { public_keys: [], backup: null };
  return {
    state: server,
    put: async ({ public_key, backup, replaces }) => {
      const current = server.public_keys.at(-1) ?? null;
      if (current !== public_key) {
        if (current !== replaces || server.public_keys.includes(public_key)) return "conflict";
        server.public_keys.push(public_key);
      }
      server.backup = backup;
      return "saved";
    },
  };
}

function newDevice(server) {
  const device = { record: null };
  device.deps = {
    random,
    load: async () => device.record,
    save: async record => { device.record = record; },
    remove: async () => { device.record = null; },
    fetchServer: async () => structuredClone(server.state),
    putServer: server.put,
  };
  return device;
}

test("the first device creates a key, and later starts keep it", async () => {
  const server = newServer();
  const phone = newDevice(server);
  const first = await openAccount("u", phone.deps);
  assert.equal(first.status, "ready");
  assert.equal(first.record.codeSaved, false);
  assert.deepEqual(server.state.public_keys, publicKeys(first.record));
  assert.ok(!JSON.stringify(server.state).includes(first.record.keys[0]), "the server never gets the private key");
  assert.ok(!JSON.stringify(server.state).includes(first.record.code), "nor the recovery code");
  assert.deepEqual(await openAccount("u", phone.deps), first);
});

test("a new device needs the recovery code, and a wrong code changes nothing", async () => {
  const server = newServer();
  const phone = newDevice(server);
  const { record } = await openAccount("u", phone.deps);
  const laptop = newDevice(server);
  assert.deepEqual(await openAccount("u", laptop.deps), { status: "needs-code", record: null });
  await assert.rejects(restoreAccount("u", "0000-0000-0000-0000-0000-0000", laptop.deps), /not right/);
  assert.equal(laptop.record, null);
  const restored = await restoreAccount("u", record.code, laptop.deps);
  assert.deepEqual(restored.record, { keys: record.keys, code: record.code, codeSaved: true, pending: false });
  assert.equal((await openAccount("u", laptop.deps)).status, "ready");
});

test("losing the code: a new key and code; the other device notices and keeps its old messages", async () => {
  const server = newServer();
  const phone = newDevice(server);
  const before = (await openAccount("u", phone.deps)).record;
  const laptop = newDevice(server);
  const after = (await resetAccount("u", laptop.deps)).record;
  assert.notEqual(after.code, before.code);
  assert.deepEqual(server.state.public_keys, [...publicKeys(before), ...publicKeys(after)]);

  const asked = await openAccount("u", phone.deps);
  assert.equal(asked.status, "needs-code");
  assert.deepEqual(asked.record.keys, before.keys);
  await assert.rejects(restoreAccount("u", before.code, phone.deps), /not right/);
  const joined = (await restoreAccount("u", after.code, phone.deps)).record;
  assert.deepEqual(joined.keys, [...before.keys, ...after.keys], "both keys, the current one last");

  // The backup now holds the old key as well, so a third device can read everything.
  const tablet = newDevice(server);
  assert.deepEqual((await restoreAccount("u", after.code, tablet.deps)).record.keys, joined.keys);
});

test("two devices setting up at once: the slower one asks for the code", async () => {
  const server = newServer();
  const [phone, laptop] = [newDevice(server), newDevice(server)];
  const results = await Promise.all([openAccount("u", phone.deps), openAccount("u", laptop.deps)]);
  assert.deepEqual(results.map(r => r.status).sort(), ["needs-code", "ready"]);
  assert.equal(server.state.public_keys.length, 1);
});

test("a connection lost while saving never loses the key", async () => {
  for (const reached of [false, true]) {
    const server = newServer();
    const phone = newDevice(server);
    const flaky = { ...phone.deps, putServer: async body => { if (reached) await server.put(body); throw new Error("offline"); } };
    await assert.rejects(openAccount("u", flaky), /offline/);
    const again = await openAccount("u", phone.deps);
    assert.equal(again.status, "ready");
    assert.deepEqual(server.state.public_keys, publicKeys(again.record), `request reached the server: ${reached}`);
  }
});

test("if the device cannot save the key, nothing is published", async () => {
  const server = newServer();
  const phone = newDevice(server);
  await assert.rejects(openAccount("u", { ...phone.deps, save: async () => { throw new Error("storage full"); } }), /storage full/);
  assert.deepEqual(server.state.public_keys, []);
});

test("a live demo replaces a missing key by itself", async () => {
  const server = newServer();
  await openAccount("demo", newDevice(server).deps, true);
  const second = await openAccount("demo", newDevice(server).deps, true);
  assert.equal(second.status, "ready");
  assert.equal(server.state.public_keys.at(-1), publicKeys(second.record).at(-1));
});
