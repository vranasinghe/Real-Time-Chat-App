// The staff API against a real PostgreSQL database and the real Express app.
// Same rules as integration.test.js: a local throwaway database only.

const url = process.env.TEST_DATABASE_URL;
const test = require("node:test");

if (!url) {
  test("admin integration tests need TEST_DATABASE_URL", { skip: true }, () => {});
  return;
}
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(url).hostname)) {
  throw new Error("Refusing to run admin integration tests against a database that is not local");
}

const ADMIN_ORIGIN = "https://admin.example.test";
process.env.DATABASE_URL = url;
process.env.JWT_SECRET = "integration-test-secret-integration-test-123";
process.env.CORS_ORIGIN = "https://app.example.test";
process.env.NODE_ENV = "test";
process.env.API_RATE_LIMIT = "100000";
process.env.ADMIN_ORIGIN = ADMIN_ORIGIN;
process.env.ADMIN_TOTP_KEY = "integration-admin-key-integration-admin-key";
process.env.ADMIN_LOGIN_IP_LIMIT = "100000";
delete process.env.RENDER;
delete process.env.RESEND_API_KEY;

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const { server, io } = require("../index");
const db = require("../db");
const config = require("../config");
const session = require("../session");
const { userRoom } = require("../realtime");
const { STATUS_REASONS } = require("../eligibility");
const { io: connect } = require("socket.io-client");
const totp = require("../admin/totp");
const { createStaff, disableStaff } = require("../admin/staff");
const { purgeReviewedPhotos } = require("../privatePhotos");

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
let base;

test.before(async () => {
  await db.initDb();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}/api/admin`;
});
test.after(async () => {
  await new Promise((r) => io.close(r));
  await db.close();
});

const BROWSER = { Origin: ADMIN_ORIGIN, "X-Requested-With": "dateza-admin" };
async function call(method, path, { cookie, body, headers = BROWSER } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json", ...headers, ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  let data = bytes;
  try { data = JSON.parse(bytes.toString("utf8")); } catch { /* a photo, or no body */ }
  return { status: res.status, data, bytes, headers: res.headers, cookie: res.headers.get("set-cookie") };
}

const newStaff = (role = "moderator") => createStaff({ email: `staff-${crypto.randomUUID()}@example.test`, role });
const codeFor = (staff, offset = 0) => totp.codeAt(staff.secret, Math.floor(Date.now() / 30000) + offset);
const signIn = (staff, over = {}) => call("POST", "/login", { body: { email: staff.email, password: staff.password, code: codeFor(staff), ...over } });
async function signedIn(role) {
  const staff = await newStaff(role);
  const res = await signIn(staff);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return { ...staff, cookie: res.cookie.split(";")[0] };
}
const audit = async (staffId) => (await db.query("SELECT action, target_id, report_id, note FROM audit_events WHERE staff_id = $1 ORDER BY id", [staffId])).rows;

async function member(name) {
  const id = crypto.randomUUID();
  await db.query("INSERT INTO profiles (id, email, password, name) VALUES ($1, $2, 'x', $3)", [id, `${id}@example.test`, name]);
  return { id, name };
}
async function report({ reason = "harassment", message = null, isDemo = false, photoId = null, createdAt = new Date() } = {}) {
  const [reporter, reported] = [await member("Reporter"), await member("Reported")];
  const id = crypto.randomUUID();
  await db.query(
    `INSERT INTO user_reports (id, reporter_id, reported_id, reason, details, evidence, is_demo, private_photo_id, created_at)
     VALUES ($1, $2, $3, $4, 'Please look', $5, $6, $7, $8)`,
    [id, reporter.id, reported.id, reason, { profile: { name: "Name then", bio: "Bio then" }, message }, isDemo, photoId, createdAt]
  );
  return { id, reporter, reported };
}
async function photoReport({ removed = false } = {}) {
  const photoId = crypto.randomUUID();
  const r = await report({ photoId });
  await db.query("INSERT INTO private_photos (id, owner_id, content_type, data, bytes, deleted_at) VALUES ($1, $2, 'image/png', $3, $4, $5)",
    [photoId, r.reported.id, PNG, PNG.length, removed ? new Date() : null]);
  return { ...r, photoId };
}

// ---- signing in --------------------------------------------------------------------------------

test("password and code together open a session in a cookie scripts cannot read", async () => {
  const staff = await newStaff("admin");
  const res = await signIn(staff);
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { staff: { email: staff.email, role: "admin" } });
  assert.match(res.cookie, /HttpOnly/i);
  assert.match(res.cookie, /SameSite=Strict/i);
  assert.match(res.cookie, /Path=\/api\/admin/i);
  const cookie = res.cookie.split(";")[0];
  const me = await call("GET", "/me", { cookie });
  assert.deepEqual(me.data, { staff: { email: staff.email, role: "admin" } });
  assert.equal(me.headers.get("cache-control"), "no-store");
  assert.deepEqual((await audit(staff.id)).map((e) => e.action), ["login"]);

  const token = cookie.split("=")[1];
  assert.equal((await db.query("SELECT 1 FROM admin_sessions WHERE token_hash = $1", [token])).rowCount, 0, "only a hash is stored");
});

test("every failed sign-in gets the same answer, whatever was wrong", async () => {
  const staff = await newStaff();
  const gone = await newStaff();
  await disableStaff(gone.email);
  const wrongCode = String((Number(codeFor(staff)) + 1) % 1000000).padStart(6, "0");
  const failures = [
    await signIn(staff, { password: "Wrong#Pass1" }),
    await signIn(staff, { code: wrongCode }),
    await signIn(staff, { code: undefined }),
    await signIn(staff, { password: { $ne: null } }),
    await signIn(staff, { email: "nobody@example.test" }),
    await signIn(gone),
  ];
  for (const f of failures) {
    assert.equal(f.status, 401);
    assert.deepEqual(f.data, failures[0].data);
    assert.equal(f.cookie, null);
  }
  assert.deepEqual((await audit(staff.id)).map((e) => e.action), Array(4).fill("login_failed"));
});

test("a code cannot be used twice, even by two requests at once", async () => {
  const staff = await newStaff();
  const results = await Promise.all([signIn(staff), signIn(staff)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 401]);
  assert.equal((await signIn(staff)).status, 401);
  assert.equal((await signIn(staff, { code: codeFor(staff, 1) })).status, 200, "the next code works");
});

test("ten failures stop further tries for that e-mail, without affecting anyone else", async () => {
  const staff = await newStaff();
  for (let i = 0; i < 10; i++) assert.equal((await signIn(staff, { password: "Wrong#Pass1" })).status, 401);
  assert.equal((await signIn(staff, { email: ` ${staff.email.toUpperCase()} ` })).status, 429);
  assert.equal((await signIn(await newStaff())).status, 200);
});

test("signing in and signing out need the dashboard's own origin and header", async () => {
  const staff = await newStaff();
  const body = { email: staff.email, password: staff.password, code: codeFor(staff) };
  for (const headers of [{}, { Origin: ADMIN_ORIGIN }, { "X-Requested-With": "dateza-admin" }, { ...BROWSER, Origin: "https://app.example.test" }]) {
    assert.equal((await call("POST", "/login", { body, headers })).status, 403);
  }
  const { cookie } = await signedIn();
  assert.equal((await call("POST", "/logout", { cookie, headers: {} })).status, 403);
  assert.equal((await call("GET", "/me", { cookie })).status, 200);
});

// ---- sessions ----------------------------------------------------------------------------------

test("no staff route opens without a staff session, and a member's token is not one", async () => {
  const someone = await member("Member");
  const token = session.signAccessToken({ id: someone.id, email: "x@example.test", token_version: 0 }, "web");
  const { id } = await report();
  const routes = [["GET", "/me"], ["POST", "/logout"], ["GET", "/reports"], ["GET", `/reports/${id}`], ["GET", `/reports/${id}/photo`], ["POST", `/reports/${id}/resolve`],
    ["POST", `/reports/${id}/suspend`], ["POST", `/reports/${id}/ban`], ["POST", `/reports/${id}/reinstate`]];
  for (const [method, path] of routes) {
    for (const credentials of [{}, { Authorization: `Bearer ${token}` }, { Cookie: `dateza_session=${token}` }, { Cookie: `dateza_staff=${token}` }]) {
      assert.equal((await call(method, path, { headers: { ...BROWSER, ...credentials } })).status, 401, `${method} ${path}`);
    }
  }
});

test("a session ends on sign-out, after 30 idle minutes, after 8 hours and when the account is disabled", async () => {
  const alive = async (s) => (await call("GET", "/me", { cookie: s.cookie })).status;
  const out = await signedIn();
  assert.equal((await call("POST", "/logout", { cookie: out.cookie })).status, 204);
  assert.equal(await alive(out), 401);
  assert.deepEqual((await audit(out.id)).map((e) => e.action), ["login", "logout"]);

  const idle = await signedIn();
  await db.query("UPDATE admin_sessions SET last_seen_at = now() - interval '29 minutes' WHERE staff_id = $1", [idle.id]);
  assert.equal(await alive(idle), 200, "using it resets the idle clock");
  await db.query("UPDATE admin_sessions SET last_seen_at = last_seen_at - interval '29 minutes' WHERE staff_id = $1", [idle.id]);
  assert.equal(await alive(idle), 200);
  await db.query("UPDATE admin_sessions SET last_seen_at = now() - interval '31 minutes' WHERE staff_id = $1", [idle.id]);
  assert.equal(await alive(idle), 401);

  const old = await signedIn();
  await db.query("UPDATE admin_sessions SET created_at = now() - interval '481 minutes' WHERE staff_id = $1", [old.id]);
  assert.equal(await alive(old), 401);

  const disabled = await signedIn();
  await disableStaff(disabled.email);
  assert.equal(await alive(disabled), 401);
});

test("the whole API answers 404 while it is not configured", async () => {
  const staff = await signedIn();
  config.admin.enabled = false;
  try {
    assert.equal((await call("GET", "/me", { cookie: staff.cookie })).status, 404);
    assert.equal((await signIn(staff)).status, 404);
  } finally {
    config.admin.enabled = true;
  }
});

// ---- reports -----------------------------------------------------------------------------------

test("open reports: underage first, then oldest first, without demo or closed ones", async () => {
  const { cookie } = await signedIn();
  const newer = await report({ createdAt: new Date("2020-01-02") });
  const older = await report({ createdAt: new Date("2020-01-01") });
  const underage = await report({ reason: "underage" });
  const demo = await report({ isDemo: true });
  const closed = await report();
  await db.query("UPDATE user_reports SET reviewed_at = now() WHERE id = $1", [closed.id]);

  const res = await call("GET", "/reports?limit=100", { cookie });
  assert.equal(res.status, 200);
  const ids = res.data.reports.map((r) => r.id);
  const at = (r) => ids.indexOf(r.id);
  assert.ok(at(underage) >= 0 && at(underage) < at(older) && at(older) < at(newer));
  assert.deepEqual([at(demo), at(closed)], [-1, -1]);
  assert.deepEqual(res.data.reports[at(older)], {
    id: older.id, reason: "harassment", created_at: "2020-01-01T00:00:00.000Z", reviewed_at: null, outcome: null,
    reported: { id: older.reported.id, name: "Reported", status: "active" }, has_message: false, has_photo: false,
  });
  assert.equal(res.data.total, ids.length);

  const done = await call("GET", "/reports?status=closed&limit=100", { cookie });
  assert.ok(done.data.reports.some((r) => r.id === closed.id));
  assert.ok(!done.data.reports.some((r) => r.id === older.id));
});

test("the list is read in pages, and nonsense paging is refused", async () => {
  const { cookie } = await signedIn();
  await report();
  await report();
  const [first, second] = [await call("GET", "/reports?limit=1", { cookie }), await call("GET", "/reports?limit=1&offset=1", { cookie })];
  assert.equal(first.data.reports.length, 1);
  assert.notEqual(first.data.reports[0].id, second.data.reports[0].id);
  for (const q of ["limit=0", "limit=101", "limit=x", "offset=-1", "offset=1.5", "status=all"]) {
    assert.equal((await call("GET", `/reports?${q}`, { cookie })).status, 400, q);
  }
});

test("a report shows the evidence saved with it, and looking at it is recorded", async () => {
  const staff = await signedIn();
  const message = { id: 1, sender_id: "s", kind: "text", body: "abusive words", created_at: "2026-01-01T00:00:00Z" };
  const r = await report({ message });
  const res = await call("GET", `/reports/${r.id}`, { cookie: staff.cookie });
  assert.equal(res.status, 200);
  assert.equal(res.data.details, "Please look");
  assert.deepEqual(res.data.profile_then, { name: "Name then", bio: "Bio then" });
  assert.deepEqual(res.data.message, { kind: "text", text: "abusive words", sealed: false, created_at: message.created_at });
  assert.deepEqual([res.data.reporter.id, res.data.reported.id, res.data.reported.status], [r.reporter.id, r.reported.id, "active"]);
  assert.equal(res.data.photo, null);
  assert.deepEqual((await audit(staff.id)).at(-1), { action: "report_viewed", target_id: r.reported.id, report_id: r.id, note: null });
});

test("a message nobody could open, or a photo message, is named but its body is never sent", async () => {
  const { cookie } = await signedIn();
  const secret = "SECRET-BODY";
  const bodyOf = async (message) => {
    const r = await report({ message: { created_at: "2026-01-01T00:00:00Z", body: secret, ...message } });
    const res = await call("GET", `/reports/${r.id}`, { cookie });
    assert.ok(!res.bytes.includes(secret), JSON.stringify(message));
    return res.data.message;
  };
  assert.deepEqual(await bodyOf({ kind: "text", encrypted: true, opened: false }), { kind: "text", text: null, sealed: true, created_at: "2026-01-01T00:00:00Z" });
  assert.equal((await bodyOf({ kind: "image", encrypted: true, opened: true })).text, null);
  assert.equal((await bodyOf({ kind: "image" })).sealed, false);
});

test("a report outlives the accounts in it", async () => {
  const { cookie } = await signedIn();
  const r = await report();
  await db.query("DELETE FROM profiles WHERE id = ANY($1)", [[r.reporter.id, r.reported.id]]);
  const res = await call("GET", `/reports/${r.id}`, { cookie });
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.reported, { id: r.reported.id, name: null, status: null, suspended_until: null });
});

test("unknown, malformed and demo report ids are all 404", async () => {
  const { cookie } = await signedIn();
  const demo = await report({ isDemo: true });
  for (const id of [crypto.randomUUID(), "x", demo.id]) {
    assert.equal((await call("GET", `/reports/${id}`, { cookie })).status, 404);
    assert.equal((await call("GET", `/reports/${id}/photo`, { cookie })).status, 404);
    assert.equal((await call("POST", `/reports/${id}/resolve`, { cookie, body: { outcome: "no_action" } })).status, 404);
  }
});

test("a reported photo is served only through its report, and each look is recorded", async () => {
  const staff = await signedIn();
  const r = await photoReport({ removed: true });
  const detail = await call("GET", `/reports/${r.id}`, { cookie: staff.cookie });
  assert.deepEqual(detail.data.photo, { stored: true, deleted_when_closed: true });
  const photo = await call("GET", `/reports/${r.id}/photo`, { cookie: staff.cookie });
  assert.equal(photo.status, 200);
  assert.deepEqual(photo.bytes, PNG);
  assert.equal(photo.headers.get("content-type"), "image/png");
  assert.equal(photo.headers.get("cache-control"), "no-store");
  assert.equal((await audit(staff.id)).at(-1).action, "photo_viewed");
  assert.equal((await call("GET", `/reports/${(await report()).id}/photo`, { cookie: staff.cookie })).status, 404);
});

test("the delete warning is about this report being the last one open for a removed photo", async () => {
  const { cookie } = await signedIn();
  const photoOf = async (id) => (await call("GET", `/reports/${id}`, { cookie })).data.photo;
  const kept = await photoReport();
  assert.deepEqual(await photoOf(kept.id), { stored: true, deleted_when_closed: false });
  const removed = await photoReport({ removed: true });
  const other = await report({ photoId: removed.photoId });
  assert.equal((await photoOf(removed.id)).deleted_when_closed, false, "another report still needs it");
  assert.equal((await call("POST", `/reports/${other.id}/resolve`, { cookie, body: { outcome: "no_action" } })).status, 200);
  assert.equal((await photoOf(removed.id)).deleted_when_closed, true);
  assert.equal((await call("POST", `/reports/${removed.id}/resolve`, { cookie, body: { outcome: "no_action" } })).status, 200);
  await purgeReviewedPhotos();
  assert.deepEqual(await photoOf(removed.id), { stored: false, deleted_when_closed: false });
  assert.equal((await call("GET", `/reports/${removed.id}/photo`, { cookie })).status, 404);
});

test("closing a report records who, what and why, once", async () => {
  const staff = await signedIn();
  const r = await report();
  const close = (body) => call("POST", `/reports/${r.id}/resolve`, { cookie: staff.cookie, body });
  for (const bad of [{}, { outcome: "maybe" }, { outcome: "no_action", note: 5 }, { outcome: "no_action", note: "x".repeat(1001) }]) {
    assert.equal((await close(bad)).status, 400);
  }
  assert.equal((await call("POST", `/reports/${r.id}/resolve`, { cookie: staff.cookie, body: { outcome: "no_action" }, headers: {} })).status, 403);

  const results = await Promise.all([close({ outcome: "action_taken", note: " Warned " }), close({ outcome: "action_taken", note: " Warned " })]);
  assert.deepEqual(results.map((x) => x.status).sort(), [200, 409]);
  const row = (await db.query("SELECT reviewed_at, reviewed_by, outcome, review_note FROM user_reports WHERE id = $1", [r.id])).rows[0];
  assert.ok(row.reviewed_at);
  assert.deepEqual([row.reviewed_by, row.outcome, row.review_note], [staff.id, "action_taken", "Warned"]);
  const closed = (await audit(staff.id)).filter((e) => e.action === "report_closed");
  assert.deepEqual(closed, [{ action: "report_closed", target_id: r.reported.id, report_id: r.id, note: "action_taken: Warned" }]);
  const detail = (await call("GET", `/reports/${r.id}`, { cookie: staff.cookie })).data;
  assert.deepEqual([detail.outcome, detail.review_note, detail.reviewed_by], ["action_taken", "Warned", staff.email]);
});

// ---- the demo admin button (a local convenience, see config.js) -----------------------------------

test("the demo admin button is off by default", async () => {
  assert.deepEqual((await call("GET", "/demo")).data, { enabled: false });
  const res = await call("POST", "/demo");
  assert.deepEqual([res.status, res.cookie], [404, null]);
  assert.equal((await db.query("SELECT 1 FROM admin_users WHERE email = 'demo-admin@example.test'")).rowCount, 0);
});

test("where it is on, the button opens a recorded admin session, and always the same account", async () => {
  config.admin.demoLogin = true;
  try {
    assert.deepEqual((await call("GET", "/demo")).data, { enabled: true });
    assert.equal((await call("POST", "/demo", { headers: {} })).status, 403, "only from the dashboard itself");
    const opened = await Promise.all([call("POST", "/demo"), call("POST", "/demo")]);
    for (const res of opened) {
      assert.deepEqual([res.status, res.data], [200, { staff: { email: "demo-admin@example.test", role: "admin" } }]);
      assert.equal((await call("GET", "/me", { cookie: res.cookie.split(";")[0] })).status, 200);
    }
    const accounts = (await db.query("SELECT id FROM admin_users WHERE email = 'demo-admin@example.test'")).rows;
    assert.equal(accounts.length, 1);
    assert.deepEqual((await audit(accounts[0].id)).map((e) => [e.action, e.note]), [["login", "demo button"], ["login", "demo button"]]);

    await disableStaff("demo-admin@example.test");
    assert.equal((await call("POST", "/demo")).status, 403, "a disabled account stays disabled");
  } finally {
    config.admin.demoLogin = false;
  }
});

// ---- acting on the account ---------------------------------------------------------------------

const act = (staff, r, action, body) => call("POST", `/reports/${r.id}/${action}`, { cookie: staff.cookie, body });
const account = async (r) => (await db.query("SELECT status, status_reason, suspended_until, token_version FROM profiles WHERE id = $1", [r.reported.id])).rows[0];
const detailOf = async (staff, r) => (await call("GET", `/reports/${r.id}`, { cookie: staff.cookie })).data;

test("a moderator suspends for a set time: recorded, shown with the report, and the report stays open", async () => {
  const staff = await signedIn();
  const r = await report();
  assert.equal((await act(staff, r, "suspend", { reason: "harassment", days: 7, note: " Threats " })).status, 200);
  const { status, suspended_until: until } = await account(r);
  assert.equal(status, "suspended");
  assert.ok(Math.abs(until - Date.now() - 7 * 86400_000) < 60_000);
  assert.deepEqual((await audit(staff.id)).at(-1), { action: "member_suspended", target_id: r.reported.id, report_id: r.id, note: "7 days, harassment: Threats" });
  const detail = await detailOf(staff, r);
  assert.deepEqual([detail.reported.status, detail.reported.suspended_until, detail.reviewed_at], ["suspended", until.toISOString(), null]);
  assert.deepEqual(detail.history.map(({ at, ...h }) => [typeof at, h]), [["string", { action: "member_suspended", by: staff.email, note: "7 days, harassment: Threats" }]]);
});

test("a suspension without an end lasts, and one whose end has passed no longer counts", async () => {
  const staff = await signedIn();
  const r = await report();
  assert.equal((await act(staff, r, "suspend", { reason: "harassment", days: null, note: "Age check" })).status, 200);
  assert.equal((await account(r)).suspended_until, null);
  assert.equal((await audit(staff.id)).at(-1).note, "until lifted, harassment: Age check");
  await db.query("UPDATE profiles SET suspended_until = now() - interval '1 minute' WHERE id = $1", [r.reported.id]);
  const { reported } = await detailOf(staff, r);
  assert.deepEqual([reported.status, reported.suspended_until], ["active", null]);
  assert.equal((await act(staff, r, "suspend", { reason: "harassment", days: 1, note: "Again" })).status, 200);
});

test("suspending ends the member's session and closes the open connection at once", async () => {
  const staff = await signedIn();
  const r = await report();
  await db.query("UPDATE profiles SET birthdate = '1990-01-01', email_verified_at = now(), profile_completed_at = now() WHERE id = $1", [r.reported.id]);
  const token = session.signAccessToken({ id: r.reported.id, email: "x@example.test", token_version: 0 }, "native");
  const origin = base.replace("/api/admin", "");
  const socket = connect(origin, { auth: { token }, reconnection: false, transports: ["websocket"] });
  await new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("connect_error", reject); });
  assert.equal((await io.in(userRoom(r.reported.id)).fetchSockets()).length, 1);
  const closed = new Promise((resolve) => socket.once("disconnect", resolve));
  assert.equal((await act(staff, r, "suspend", { reason: "harassment", days: 1, note: "Threats" })).status, 200);
  assert.equal(await closed, "io server disconnect");
  const me = await fetch(`${origin}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
  const { code, notice } = await me.json();
  assert.deepEqual([me.status, code], [401, "account_suspended"]);
  assert.deepEqual(notice, { reason: STATUS_REASONS.harassment, until: (await account(r)).suspended_until.toISOString() });
});

test("the member is told the chosen reason and the end date, never the staff note, and only with the right password", async () => {
  const [staff, admin, r] = [await signedIn("moderator"), await signedIn("admin"), await report()];
  const password = "Right#Pass1234";
  const email = `told-${crypto.randomUUID()}@example.test`;
  await db.query("UPDATE profiles SET email = $2, password = $3 WHERE id = $1", [r.reported.id, email, await bcrypt.hash(password, 4)]);
  const login = async (pass) => {
    const res = await fetch(base.replace("/admin", "/auth/login"), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: pass }),
    });
    return { status: res.status, data: await res.json() };
  };
  assert.equal((await act(staff, r, "suspend", { reason: "scam", days: 7, note: "Reported by Nadia" })).status, 200);
  assert.deepEqual(await login(password), {
    status: 403,
    data: {
      error: "This account is suspended.", code: "account_suspended",
      notice: { reason: STATUS_REASONS.scam, until: (await account(r)).suspended_until.toISOString() },
    },
  });
  assert.deepEqual(Object.keys((await login("Wrong#Pass1234")).data), ["error", "code"], "a stranger learns nothing");

  assert.equal((await act(admin, r, "ban", { reason: "impersonation", note: "x" })).status, 200);
  assert.deepEqual((await login(password)).data.notice, { reason: STATUS_REASONS.impersonation, until: null });
  assert.equal((await audit(admin.id)).at(-1).note, "impersonation: x");

  assert.equal((await act(admin, r, "reinstate", { note: "x" })).status, 200);
  assert.equal((await account(r)).status_reason, null, "a lifted restriction leaves no reason behind");
  assert.equal((await login(password)).status, 200);
});

test("only an admin can ban or reinstate", async () => {
  const [moderator, admin] = [await signedIn("moderator"), await signedIn("admin")];
  const r = await report();
  const refused = await act(moderator, r, "ban", { reason: "harassment", note: "x" });
  assert.deepEqual([refused.status, refused.data.code], [403, "admin_only"]);
  assert.equal((await account(r)).status, "active");

  assert.equal((await act(moderator, r, "suspend", { reason: "harassment", days: 30, note: "Threats" })).status, 200);
  assert.equal((await act(moderator, r, "reinstate", { note: "x" })).status, 403);
  assert.equal((await act(admin, r, "ban", { reason: "harassment", note: "Repeated threats" })).status, 200);
  assert.deepEqual([(await account(r)).status, (await account(r)).suspended_until], ["banned", null]);
  assert.equal((await act(admin, r, "reinstate", { note: "Mistaken identity" })).status, 200);
  assert.equal((await account(r)).status, "active");
  assert.deepEqual((await detailOf(admin, r)).history.map((h) => [h.action, h.by]), [
    ["member_reinstated", admin.email], ["member_banned", admin.email], ["member_suspended", moderator.email],
  ], "newest first");
});

test("an action that does not fit the account's state changes nothing", async () => {
  const admin = await signedIn("admin");
  const r = await report();
  const refuse = async (action, body) => {
    const before = await account(r);
    const res = await act(admin, r, action, { note: "x", reason: "scam", ...body });
    assert.deepEqual([res.status, res.data.code], [409, "status_conflict"], action);
    assert.deepEqual(await account(r), before);
  };
  await refuse("reinstate");
  await act(admin, r, "suspend", { reason: "harassment", days: 30, note: "x" });
  await refuse("suspend", { days: 1 }); // otherwise anyone could shorten a suspension
  await act(admin, r, "ban", { reason: "harassment", note: "x" });
  await refuse("suspend", { days: 1 }); // otherwise a suspension could lift a ban
  await refuse("ban");
  for (const status of ["deleted", "pending_deletion"]) {
    await db.query("UPDATE profiles SET status = $2 WHERE id = $1", [r.reported.id, status]);
    for (const action of ["suspend", "ban", "reinstate"]) await refuse(action, { days: 1 });
  }
  const gone = await report();
  await db.query("DELETE FROM profiles WHERE id = $1", [gone.reported.id]);
  assert.equal((await act(admin, gone, "ban", { reason: "harassment", note: "x" })).status, 409);
});

test("two people suspending at once: one succeeds", async () => {
  const [a, b, r] = [await signedIn(), await signedIn(), await report()];
  const results = await Promise.all([act(a, r, "suspend", { reason: "harassment", days: 1, note: "x" }), act(b, r, "suspend", { reason: "harassment", days: 30, note: "x" })]);
  assert.deepEqual(results.map((x) => x.status).sort(), [200, 409]);
});

test("an action needs a reason, a known duration, a real report and the dashboard's own request", async () => {
  const admin = await signedIn("admin");
  const r = await report();
  for (const note of [undefined, "", "  ", 5, "x".repeat(1001)]) {
    for (const action of ["suspend", "ban", "reinstate"]) assert.equal((await act(admin, r, action, { days: 1, reason: "scam", note })).status, 400, action);
  }
  for (const days of [undefined, 0, -1, 2, 1.5, "7", 100000]) assert.equal((await act(admin, r, "suspend", { reason: "harassment", days, note: "x" })).status, 400, String(days));
  for (const reason of [undefined, null, "", 5, "Harassment", "toString", ["scam"]]) {
    for (const action of ["suspend", "ban"]) assert.equal((await act(admin, r, action, { days: 1, note: "x", reason })).status, 400, `${action} ${reason}`);
  }
  const demo = await report({ isDemo: true });
  for (const id of [demo.id, crypto.randomUUID(), "x"]) assert.equal((await act(admin, { id }, "ban", { reason: "harassment", note: "x" })).status, 404);
  assert.equal((await call("POST", `/reports/${r.id}/ban`, { cookie: admin.cookie, body: { note: "x" }, headers: {} })).status, 403);
  assert.equal((await account(r)).status, "active");
});

test("a closed report still allows an action, so a mistake can be put right", async () => {
  const admin = await signedIn("admin");
  const r = await report();
  await act(admin, r, "ban", { reason: "harassment", note: "x" });
  await act(admin, r, "resolve", { outcome: "action_taken" });
  assert.equal((await act(admin, r, "reinstate", { note: "Wrong person" })).status, 200);
});

// ---- the record --------------------------------------------------------------------------------

test("when the record cannot be written, nothing is shown, closed or suspended", async () => {
  const staff = await signedIn();
  const r = await photoReport();
  await db.query(`CREATE FUNCTION refuse_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit is down'; END $$`);
  await db.query("CREATE TRIGGER refuse_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION refuse_audit()");
  try {
    for (const path of [`/reports/${r.id}`, `/reports/${r.id}/photo`]) {
      const res = await call("GET", path, { cookie: staff.cookie });
      assert.equal(res.status, 500);
      assert.deepEqual(Object.keys(res.data), ["error"]);
    }
    assert.equal((await call("POST", `/reports/${r.id}/resolve`, { cookie: staff.cookie, body: { outcome: "no_action" } })).status, 500);
    assert.equal((await act(staff, r, "suspend", { reason: "harassment", days: 1, note: "x" })).status, 500);
  } finally {
    await db.query("DROP TRIGGER refuse_audit ON audit_events");
    await db.query("DROP FUNCTION refuse_audit()");
  }
  assert.equal((await db.query("SELECT reviewed_at FROM user_reports WHERE id = $1", [r.id])).rows[0].reviewed_at, null);
  assert.deepEqual(await account(r), { status: "active", status_reason: null, suspended_until: null, token_version: 0 });
});

test("the record cannot be edited or deleted", async () => {
  const staff = await signedIn();
  await assert.rejects(db.query("UPDATE audit_events SET action = 'x' WHERE staff_id = $1", [staff.id]), /append-only/);
  await assert.rejects(db.query("DELETE FROM audit_events WHERE staff_id = $1", [staff.id]), /append-only/);
});

test("a second staff account with the same e-mail is refused", async () => {
  const staff = await newStaff();
  await assert.rejects(createStaff({ email: staff.email.toUpperCase(), role: "admin" }), /already exists/);
  await assert.rejects(createStaff({ email: "x@example.test", role: "owner" }), /role/);
  await assert.rejects(disableStaff("nobody@example.test"), /no active staff account/i);
});
