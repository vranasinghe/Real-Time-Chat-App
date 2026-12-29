// Database-free test: on web, live demo sessions are per tab (bearer token), never the shared
// cookie. With a cookie, signing in as Elena in a second tab turned the Alex tab into Elena, so
// "Alex" never received her messages.

process.env.JWT_SECRET = process.env.JWT_SECRET || "demo-session-test-secret-demo-session-test-123";
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgresql://nobody:nobody@127.0.0.1:1/none"; // never connected to
process.env.DEMO_LOGIN_ENABLED = "true";
process.env.OBJECT_STORAGE_DRIVER = "postgres"; // Keep the database-free demo tests off external storage.

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

const db = require("../db");
const config = require("../config");
const session = require("../session");

config.demoLoginEnabled = true;
const rooms = new Map();
db.withTransaction = async run => run(async (sql, params) => {
  if (sql.includes("INSERT INTO demo_rooms")) {
    const [id, host_persona] = params;
    const room = { id, host_persona, expires_at: new Date(Date.now() + 3600000) };
    rooms.set(id, room);
    return { rows: [room] };
  }
  if (sql.includes("SELECT p.*, r.expires_at")) {
    const id = params[0];
    const room = [...rooms.values()].find(room => id.startsWith(`demo-${room.id}-`));
    return { rows: [{
      id, demo_room_id: room.id, demo_persona: room.host_persona, demo_expires_at: room.expires_at,
      email: `${id}@dateza.local`, password: "x", token_version: 0, is_demo: true,
      status: "active", birthdate: "1998-03-12", email_verified_at: new Date(), profile_completed_at: new Date(),
    }] };
  }
  return { rows: [] };
});
session.setUserLookup(async id => {
  const room = [...rooms.values()].find(room => id.startsWith(`demo-${room.id}-`));
  return room ? {
    token_version: 0, is_demo: true, status: "active", birthdate: "1998-03-12",
    email_verified_at: new Date(), profile_completed_at: new Date(), id,
    demo_room_id: room.id, demo_expires_at: room.expires_at,
  } : null;
});

const demo = require("../demo");
const auth = require("../auth");

function startApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/auth/demo", demo.router);
  app.use("/api/auth", auth.router);
  app.get("/whoami", session.authenticateToken, (req, res) => res.json({ id: req.user.id }));
  return new Promise((resolve) => {
    const server = app.listen(0, () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

const webHeaders = { "Content-Type": "application/json", "X-Client-Platform": "web", "X-Requested-With": "dateza" };

test("web demo login returns a per-tab token and sets no shared cookie", async (t) => {
  const { server, base } = await startApp();
  t.after(() => server.close());

  const login = async (persona) => {
    const r = await fetch(`${base}/api/auth/demo`, { method: "POST", headers: webHeaders, body: JSON.stringify({ persona }) });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("set-cookie"), null, "demo login must not overwrite the browser's shared cookie");
    const body = await r.json();
    assert.equal(typeof body.token, "string");
    assert.equal(body.user.password, undefined);
    return body;
  };
  const alex = await login("alex");
  const elena = await login("elena");

  // Same browser: whatever cookie is present, each tab's bearer token decides who it is.
  const elenaCookie = `${config.cookie.name}=${encodeURIComponent(elena.token)}`;
  const who = async (token) =>
    (await (await fetch(`${base}/whoami`, { headers: { Authorization: `Bearer ${token}`, Cookie: elenaCookie } })).json()).id;
  assert.equal(await who(alex.token), alex.user.id);
  assert.notEqual(alex.user.demo_room_id, elena.user.demo_room_id);
  assert.equal(await who(elena.token), elena.user.id);

  // Signing a demo tab out must not clear a real member's cookie in the same browser.
  const out = await fetch(`${base}/api/auth/logout`, { method: "POST", headers: { ...webHeaders, Authorization: `Bearer ${alex.token}` } });
  assert.equal(out.status, 200);
  assert.equal(out.headers.get("set-cookie"), null);
});

test("native demo login still returns a token", async (t) => {
  const { server, base } = await startApp();
  t.after(() => server.close());
  const r = await fetch(`${base}/api/auth/demo`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ persona: "elena" }) });
  assert.equal(r.status, 200);
  assert.equal(typeof (await r.json()).token, "string");
});
