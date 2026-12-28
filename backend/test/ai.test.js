// AI writing help without a database or network: what is sent to the provider, and which answers are accepted.

process.env.JWT_SECRET = "test-secret-test-secret-test-secret-123";
process.env.DATABASE_URL = "postgresql://nobody:nobody@127.0.0.1:1/none"; // never connected to
process.env.NODE_ENV = "test";

const test = require("node:test");
const assert = require("node:assert/strict");
const provider = require("../ai/provider");
const writing = require("../ai/writing");

const failed = { code: "ai_failed" };
const text = (t) => ({ type: "text", text: t });

// ---- reading the provider's reply --------------------------------------------------------------

test("readResult takes the JSON of the last text block", () => {
  const content = [{ type: "thinking", thinking: "" }, text("first"), text('{"a":1}')];
  assert.deepEqual(provider.readResult({ stop_reason: "end_turn", content }), { a: 1 });
});
for (const stop_reason of ["refusal", "max_tokens", "schema_enforcement_failed"]) {
  test(`readResult refuses a reply that stopped with ${stop_reason}`, () => {
    assert.throws(() => provider.readResult({ stop_reason, content: [text('{"a":1}')] }), failed);
  });
}
test("readResult refuses a reply without usable JSON", () => {
  for (const content of [[], [text('{"a":')], [text("null")]]) {
    assert.throws(() => provider.readResult({ stop_reason: "end_turn", content }), failed);
  }
});

// ---- the request -------------------------------------------------------------------------------

test("the request asks for JSON with little effort and allows a fallback model", () => {
  const ask = { system: "s", input: { a: 1 }, schema: { type: "object" } };
  const opus = provider.buildRequest(ask, "claude-opus-5-6");
  assert.equal(opus.model, "claude-opus-5-6");
  assert.deepEqual(opus.output_config, { effort: "low", format: { type: "json_schema", schema: ask.schema } });
  assert.deepEqual(opus.messages, [{ role: "user", content: '{"a":1}' }]);
  assert.equal(opus.fallbacks, "default");
});

// ---- bios --------------------------------------------------------------------------------------

test("bios: one per style, in order", async () => {
  provider.generate = async () => ({ short: " S ", funny: "F", sincere: "I" });
  assert.deepEqual(await writing.bios({ answers: ["a", "b"], bio: "", interests: [] }),
    [{ style: "funny", text: "F" }, { style: "sincere", text: "I" }, { style: "short", text: "S" }]);
});
test("bios send only the answers, the current bio and the interests", async () => {
  let sent;
  provider.generate = async (r) => { sent = r.input; return { short: "S", funny: "F", sincere: "I" }; };
  await writing.bios({ answers: ["Hike", "Calm"], bio: "Hi", interests: ["Tea"], name: "Nobody" });
  assert.deepEqual(sent, { day_off: "Hike", friend_says: "Calm", current_bio: "Hi", interests: ["Tea"] });
});
test("bios refuse a missing style and text that is too long", async () => {
  for (const bad of [{ short: "S", funny: "F" }, { short: "S", funny: "F", sincere: "x".repeat(301) }]) {
    provider.generate = async () => bad;
    await assert.rejects(writing.bios({ answers: ["a", ""], bio: "", interests: [] }), failed);
  }
});

// ---- openers -----------------------------------------------------------------------------------

test("openers send only interests and languages", async () => {
  let sent;
  provider.generate = async (r) => { sent = r.input; return { openers: ["a", "b", "c"] }; };
  assert.deepEqual(await writing.openers({ mine: ["Hiking"], theirs: ["Tea"], languages: ["si"] }), ["a", "b", "c"]);
  assert.deepEqual(sent, { my_interests: ["Hiking"], their_interests: ["Tea"], languages: ["si"] });
});
for (const openers of [["a", "b"], ["a", "b", "see www.x.com"], ["a", "b", "https://x.y"], ["a", "b", "add me on site.lk"], ["a", "b", "x".repeat(201)], ["a", "b", " "], ["a", "b", 5]]) {
  test(`openers refuse unusable output: ${JSON.stringify(openers).slice(0, 40)}`, async () => {
    provider.generate = async () => ({ openers });
    await assert.rejects(writing.openers({ mine: [], theirs: [], languages: [] }), failed);
  });
}
test("openers and bios refuse links, handles and phone numbers of any kind", async () => {
  for (const bad of ["bit.ly/abc", "evil.shop", "evil.ru/x", "discord.gg/x", "youtu.be/x", "BIT.LY/abc", "Evil.Shop/x", "a@b.de", "@sam_lk", "call +94 77 123 4567", "0771234567"]) {
    provider.generate = async () => ({ openers: ["a", "b", `see ${bad} ok?`], short: "S", funny: "F", sincere: `see ${bad}` });
    await assert.rejects(writing.openers({ mine: [], theirs: [], languages: [] }), failed, bad);
    await assert.rejects(writing.bios({ answers: ["a", ""], bio: "", interests: [] }), failed, bad);
  }
});
test("ordinary punctuation is not mistaken for a link", async () => {
  const openers = ["Tea... or coffee?", "Ella.Which trail did you like?", "තේ ද කෝපි ද? Node.js at 8.30 a.m., 2024-2025, 3.5km?"];
  provider.generate = async () => ({ openers });
  assert.deepEqual(await writing.openers({ mine: [], theirs: [], languages: [] }), openers);
});

// ---- limits ------------------------------------------------------------------------------------

test("a limit of 0 means no requests, not the default", () => {
  const read = (value) => require("node:child_process").execFileSync(process.execPath,
    ["-e", "const { ai } = require('./config'); process.stdout.write(`${ai.memberDailyLimit} ${ai.dailyLimit}`)"],
    { cwd: require("node:path").join(__dirname, ".."), env: { ...process.env, AI_MEMBER_DAILY_LIMIT: value, AI_DAILY_LIMIT: value } }).toString().split("\n").at(-1);
  assert.equal(read("0"), "0 0");
  assert.equal(read(""), "10 500");
  assert.equal(read("abc"), "10 500");
});
