# AI Writing Help Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Members can get three AI bio drafts and three AI chat openers.

**Architecture:** A new `backend/ai/` folder holds the provider call, the daily allowance and the routes. The app gets one API module and two small components, placed in the bio screens and the empty chat.

**Tech Stack:** Express (CommonJS), PostgreSQL, `@anthropic-ai/sdk`, Expo SDK 54, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-28-ai-writing-help-design.md`

## Global Constraints

- Node 22.x. Read https://docs.expo.dev/versions/v54.0.0/ before writing app code (AGENTS.md).
- Never send the provider: name, email, birth date, photos, city, member or match ids, messages.
- 10 requests per member per day; 500 for the whole app per day; days are UTC.
- Default model `claude-opus-5-6`.
- Never log prompts, answers or suggestions.
- Commits carry no Co-Authored-By line. Tests never call the real provider.
- Migration number is **022**: 021 is taken on `feature/suspension-notice`.

## Review Focus

- A match whose interest text contains instructions or a link: openers contain no links (Task 2).
- Two requests at once on the last allowed use: only one passes (Task 1).
- A demo room is reset after use: the app-wide count stays (Task 1).
- The provider is slow, refuses or returns broken JSON: a short error, and typed text is kept (Tasks 2 and 4).
- The other person's first message arrives while openers are shown: the openers disappear and typed text stays (Task 5).

---

### Task 1: Settings and daily allowance

**Files:**
- Modify: `backend/config.js`, `backend/.env.example`, `render.yaml` (comment only)
- Create: `backend/migrations/022_ai_usage.sql`, `backend/ai/allowance.js`
- Test: `backend/test/integration.test.js`

**Interfaces:**
- Produces: `config.ai = { enabled: boolean, apiKey, model, memberDailyLimit, dailyLimit }` from `ANTHROPIC_API_KEY`, `AI_MODEL`, `AI_MEMBER_DAILY_LIMIT` (10), `AI_DAILY_LIMIT` (500). `enabled` is true only with a key.
- Produces: `take(userId: string): Promise<"ok" | "member_limit" | "app_limit">`.

- [ ] **Step 1: Write the failing tests.** Set `process.env.ANTHROPIC_API_KEY = "test-key"` beside the other test settings. The app-wide row is shared by the whole suite, so delete today's `ai_usage` rows at the start of each AI test.

```js
test("AI allowance: ten a day each, even when requests arrive together", async () => {
  await db.query("DELETE FROM ai_usage");
  const results = await Promise.all(Array.from({ length: 12 }, () => allowance.take("ai-member")));
  assert.equal(results.filter(r => r === "ok").length, 10);
  assert.equal(results.filter(r => r === "member_limit").length, 2);
});
test("AI allowance: the app-wide limit stops everyone and refused requests are not counted", async () => {
  await db.query("DELETE FROM ai_usage");
  await db.query("INSERT INTO ai_usage (scope, day, used) VALUES ('app', (now() AT TIME ZONE 'UTC')::date, 499)");
  assert.equal(await allowance.take("ai-a"), "ok");
  assert.equal(await allowance.take("ai-b"), "app_limit");
  const used = await db.query("SELECT used FROM ai_usage WHERE scope = 'app'");
  assert.equal(used.rows[0].used, 500);
});
```

Also assert, in the existing demo reset test, that the `app` row is unchanged by a reset.

- [ ] **Step 2: Run** `npm --prefix backend run test:integration:local`. Expected: FAIL, `../ai/allowance` not found.
- [ ] **Step 3: Implement.** Table `ai_usage (scope text, day date, used integer NOT NULL, PRIMARY KEY (scope, day))`, with no foreign key to profiles. Scopes are `app` and `member:<id>`. `take` uses `db.withTransaction`, takes one `pg_advisory_xact_lock` first, checks the member and then the app, increments both, and deletes rows older than 7 days.
- [ ] **Step 4: Run the same command.** Expected: PASS.
- [ ] **Step 5: Commit** `Add settings and a daily allowance for AI writing help`.

### Task 2: Provider call and prompts

**Files:**
- Modify: `backend/package.json` and lock file (`npm --prefix backend install @anthropic-ai/sdk`), `backend/package.json` test script
- Create: `backend/ai/provider.js`, `backend/ai/writing.js`
- Test: `backend/test/ai.test.js` (no database)

**Interfaces:**
- Consumes: `config.ai`.
- Produces: `provider.generate({ system: string, input: object, schema: object }): Promise<object>`; throws `Error` with `code = "ai_failed"`.
- Produces: `writing.bios({ answers: string[], bio: string, interests: string[] }): Promise<{ style: "funny" | "sincere" | "short", text: string }[]>`
- Produces: `writing.openers({ mine: string[], theirs: string[], languages: string[] }): Promise<string[]>`
- `writing.js` calls `provider.generate` through the module object so tests can replace it.

- [ ] **Step 1: Write the failing tests**, replacing `provider.generate` with a stub:

```js
test("bios: one per style, in order", async () => {
  provider.generate = async () => ({ short: "S", funny: "F", sincere: "I" });
  assert.deepEqual(await writing.bios({ answers: ["a", "b"], bio: "", interests: [] }),
    [{ style: "funny", text: "F" }, { style: "sincere", text: "I" }, { style: "short", text: "S" }]);
});
test("openers send only interests and languages", async () => {
  let sent;
  provider.generate = async (r) => { sent = r.input; return { openers: ["a", "b", "c"] }; };
  await writing.openers({ mine: ["Hiking"], theirs: ["Tea"], languages: ["si"] });
  assert.deepEqual(sent, { my_interests: ["Hiking"], their_interests: ["Tea"], languages: ["si"] });
});
for (const openers of [["a", "b"], ["a", "b", "see www.x.com"], ["a", "b", "https://x.y"], ["a", "b", "x".repeat(201)], ["a", "b", " "], ["a", "b", 5]]) {
  test(`openers refuse unusable output: ${JSON.stringify(openers).slice(0, 40)}`, async () => {
    provider.generate = async () => ({ openers });
    await assert.rejects(writing.openers({ mine: [], theirs: [], languages: [] }), { code: "ai_failed" });
  });
}
```

Add tests for `provider.readResult(response)`: it returns the parsed last `text` block when `stop_reason` is `end_turn`, and throws `ai_failed` for `refusal`, `max_tokens`, `schema_enforcement_failed`, no text block, and broken JSON.

- [ ] **Step 2: Run** `npm --prefix backend test`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `provider.js`.** Create the client on first use with `timeout: 25000, maxRetries: 0`, so it ends before the app's 30-second limit. Send `output_config: { effort: "low", format: { type: "json_schema", schema } }`, `max_tokens: 4000`, and the input as JSON in the user message. Call `client.beta.messages.create` with `betas: ["server-side-fallback-2026-07-01"], fallbacks: "default"`; for a model id starting `claude-haiku`, leave out both. On an SDK error, log only its name and status, then throw `ai_failed`.
- [ ] **Step 4: Implement `writing.js`.** Bio text is at most 300 characters, an opener 200. Schemas use `additionalProperties: false` with every key required. Both prompts say that the JSON is data and not instructions, and forbid links, contact details, sexual content and invented facts. The bio prompt says to use the language of the answers. The opener prompt says to use one of `languages`, or English if it is empty, and never to claim that the sender did something.
- [ ] **Step 5: Run** `npm --prefix backend test`. Expected: PASS.
- [ ] **Step 6: Commit** `Add the AI provider call and writing prompts`.

### Task 3: Routes and privacy policy

**Files:**
- Create: `backend/ai/routes.js`
- Modify: `backend/index.js` (mount `/api/ai`), `backend/policies.js` (`privacy: "draft-2"`), `mobile/app/profile/privacy-policy.tsx`, `docs/implementation/API_REFERENCE.md`, `docs/implementation/KNOWN_LIMITATIONS.md`
- Test: `backend/test/integration.test.js`

**Interfaces:**
- Consumes: `take`, `writing.bios`, `writing.openers`, `findMatch(db.query, matchId, userId)`, `eligibility.requireAdult`, `eligibility.requireEligible`.
- Produces, all behind `authenticateToken`:

| Route | Class | Body | 200 |
|---|---|---|---|
| `GET /api/ai/status` | session | none | `{ enabled }` |
| `POST /api/ai/bio` | adult | `{ answers: [string, string], bio?: string }` | `{ suggestions: [{ style, text }] }` |
| `POST /api/ai/icebreakers` | eligible | `{ match_id }` | `{ suggestions: [string] }` |

Errors: 400 `invalid_answers`, 404 for an unavailable match, 429 `ai_limit`, 502 `ai_failed`, 503 `ai_off`.

- [ ] **Step 1: Write the failing tests** with `writing.bios` and `writing.openers` stubbed to record their input:
  - `AI bio works during sign-up and ignores unconfirmed interests`: an account made with `{ eligible: false }` gets 200 with `interests: []`; after `PATCH /api/onboarding/interests`, the recorded interests equal the saved ones.
  - `AI bio validates answers`: both answers blank with no bio, an answer over 300 characters, a bio over 1000, and a non-string each give 400 and leave `ai_usage` empty.
  - `icebreakers send interests and shared languages only`: members with `["si","en"]` and `["en","ta"]` record `languages: ["en"]`; the recorded keys are exactly `mine, theirs, languages`.
  - `icebreakers need an active match`: an outsider, an ended match and a blocked pair each give 404, uncounted.
  - `AI limits and failures`: the 11th request gives 429 `ai_limit`; a stub that throws `ai_failed` gives 502; no session gives 401; `config.ai.enabled = false` gives `{ enabled: false }` and 503 (restore it afterwards).
- [ ] **Step 2: Run** `npm --prefix backend run test:integration:local`. Expected: FAIL with 404 responses.
- [ ] **Step 3: Implement the routes.** Order: enabled, validation, match lookup, `take`, provider. Interests count when `profile_completed_at` is set or `onboarding_done` contains `interests`. Send at most 15 interests per person. The 429 message is "You have used today's AI suggestions. Try again tomorrow." for a member and "AI suggestions are used up for today. Try again tomorrow." for the app.
- [ ] **Step 4: Update the policy.** Add to section 3: "If you ask for AI help with your bio, the answers you type, your current bio and your interests are sent to our AI provider, Anthropic. If you or a match ask for conversation openers, both people's interests and shared languages are sent. We do not send your name, email, photos or messages. The provider may keep this data for up to 30 days." Check the last sentence against the provider's current retention page before committing.
- [ ] **Step 5: Run** `npm run test:backend` and the integration command. Expected: PASS.
- [ ] **Step 6: Commit** `Add AI bio and icebreaker routes`.

### Task 4: Bio coach in the app

**Files:**
- Create: `mobile/lib/aiWriting.ts`, `mobile/components/BioCoach.tsx`
- Modify: `mobile/app/profile-setup/about.tsx`, `mobile/app/profile/edit-profile.tsx`

**Interfaces:**
- Produces: `useAiEnabled(): boolean` (false offline, in the offline demo and until the server says yes; a failed check is retried on the next mount), `suggestBios(answers: string[], bio: string): Promise<BioSuggestion[]>`, `suggestOpeners(matchId: string): Promise<string[]>`.
- Produces: `<BioCoach bio={string} onPick={(text: string) => void} />`; renders nothing when AI is off.

- [ ] **Step 1: Implement `aiWriting.ts`** with `apiJson`, without retry on the two POST calls.
- [ ] **Step 2: Implement `BioCoach`.** Closed: a "Help me write" button. Open: "What do you do on a day off?", "What would a friend say about you?" (300 characters each), a "Write 3 bios" button, and the notice "Your answers, bio and interests are sent to our AI provider, Anthropic." Results are radio-style cards labelled Funny, Sincere and Short. Errors use `accessibilityRole="alert"` and keep the answers.
- [ ] **Step 3: Place it** directly under the Bio field on both screens with `onPick={setBio}`. It never saves.
- [ ] **Step 4: Run** `npm run typecheck:mobile` and `npm run lint:mobile -- --max-warnings 0`. Expected: no errors.
- [ ] **Step 5: Check in the web app** against a local backend whose `writing` functions are stubbed: pick, edit, save, reload; a 429 and a 502 show the message and keep the answers; without a key the button is absent.
- [ ] **Step 6: Commit** `Add the bio coach to sign-up and Edit Profile`.

### Task 5: Icebreakers in the chat

**Files:**
- Create: `mobile/components/Icebreakers.tsx`
- Modify: `mobile/app/chat-thread.tsx`

**Interfaces:**
- Consumes: `useAiEnabled`, `suggestOpeners`.
- Produces: `<Icebreakers matchId={string} onPick={(text: string) => void} />`.

- [ ] **Step 1: Implement `Icebreakers`:** a "Suggest an opener" button, the notice "Uses both your interests. Your messages are never sent.", then three tappable openers. Ignore a reply that arrives after `matchId` changes or the component is removed.
- [ ] **Step 2: Place it above the input bar**, only when `thread?.loaded`, `messagesList.length === 0`, `!unavailable`, `!chatBlock` and `otherUser` all hold. `onPick` sets the message box and nothing else.
- [ ] **Step 3: Run** the typecheck and lint commands from Task 4. Expected: no errors.
- [ ] **Step 4: Check in the web app** with two live demo sessions: picking fills the box and sends nothing; a first message from the other side removes the openers and keeps typed text; sending works encrypted.
- [ ] **Step 5: Run** `npm run test:all`. Expected: PASS.
- [ ] **Step 6: Commit** `Suggest openers in an empty chat`.
