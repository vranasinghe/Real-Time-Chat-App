const express = require("express");
const { randomBytes, randomUUID, createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const rateLimit = require("express-rate-limit");
const db = require("./db");
const config = require("./config");
const logger = require("./logger");
const session = require("./session");
const eligibility = require("./eligibility");
const objectStorage = require("./infra/objectStorage");
const { disconnectUser, emitToUsers } = require("./realtime");
const catalogue = require("./data/showcase-profiles.json");
const IVY_SAMPLE_PHOTO = fs.readFileSync(path.join(__dirname, "public", "profiles", "ivy-tennis.png"));
const IVY_PRIVATE_BEACH_PHOTO = fs.readFileSync(path.join(__dirname, "private-fixtures", "ivy-beach.png"));
const MAX_ACTIVE_DEMO_ROOMS = Math.max(1, parseInt(process.env.DEMO_MAX_ACTIVE_ROOMS, 10) || 100);

const router = express.Router();
const invites = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.DEMO_RATE_LIMIT) || 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many demo requests. Try again later." },
});

const showcasePhotos = p => (p.photo_files ?? [`${p.key}.png`]).map(file => `/public/profiles/${file}`);
const ivy = catalogue.find(p => p.key === "ivy");
const PERSONAS = {
  alex: { name: "Alex (Demo)", birthdate: "1998-03-12", gender: "male", photos: ["/public/demo/alex.jpg"] },
  elena: { name: "Elena (Demo)", birthdate: "2000-08-15", gender: "female", photos: ["/public/demo/elena.webp"] },
  ivy: {
    name: "Ivy (Demo)", birthdate: ivy.birthdate, gender: ivy.gender, height_cm: ivy.height_cm, bio: ivy.bio,
    interests: ivy.interests, photos: ["/public/demo/ivy.jpg", ...showcasePhotos(ivy)],
  },
};
const sampleDetails = {
  maya: ["Colombo", ["si", "en"], "long_term"],
  isla: ["Kandy", ["en"], "figuring_out"],
  hana: ["Colombo", ["ta", "en"], "friendship"],
  felix: ["Colombo", ["en"], "short_term"],
};

// Every room is Alex plus one partner. The stored persona only says "alex" or "elena" (= the partner);
// demo_rooms.partner says who the partner is. See migrations/018_demo_partner.sql.
const storedPersona = role => role === "alex" ? "alex" : "elena";
const personaIn = (room, stored) => stored === "alex" ? "alex" : room.partner;
const personaId = (room, role) => `demo-${room}-${role}`;
const matchId = room => `demo-match-${room}`;
const demoSocketRoom = room => `live-demo:${room}`;
const digest = code => createHash("sha256").update(code).digest("hex");
const validInvite = code => typeof code === "string" && /^[A-Za-z0-9_-]{43}$/.test(code);
const roomHours = () => {
  const value = Number(process.env.DEMO_RETENTION_HOURS ?? 24);
  return Number.isInteger(value) && value >= 1 && value <= 168 ? value : 24;
};
const unavailable = res => res.status(410).json({ code: "demo_unavailable", error: "This demo or invite has expired, was used, or was replaced. Ask the host for a new link." });
const hostOnly = res => res.status(403).json({ error: "Only the demo host can invite a device or reset the room." });

function webOrigin() {
  for (const value of [process.env.PUBLIC_DEMO_WEB_URL, ...config.corsOrigins]) {
    try {
      const url = new URL(value);
      if (url.protocol === "https:" || (!config.isProduction && url.protocol === "http:")) return url.origin;
    } catch { /* skip missing or invalid origins */ }
  }
  return null;
}

function roomInfo(room, stored) {
  return { persona: personaIn(room, stored), isHost: room.host_persona === stored, matchId: matchId(room.id), expiresAt: room.expires_at };
}

function sendDemo(res, room, user) {
  const token = session.signAccessToken(user, "web");
  return res.json({ token, user: eligibility.withEligibility(user), room: roomInfo(room, user.demo_persona) });
}

async function loadPersona(q, room, role) {
  return (await q(
    "SELECT p.*, r.expires_at AS demo_expires_at FROM profiles p JOIN demo_rooms r ON r.id = p.demo_room_id WHERE p.id = $1",
    [personaId(room, role)]
  )).rows[0];
}

async function createRoom(q, role) {
  await q("DELETE FROM demo_rooms WHERE expires_at <= now()");
  const active = await q("SELECT COUNT(*)::int AS n FROM demo_rooms WHERE expires_at > now()");
  if ((active.rows[0]?.n ?? 0) >= MAX_ACTIVE_DEMO_ROOMS) {
    const err = new Error("demo_capacity_reached");
    err.code = "demo_capacity_reached";
    throw err;
  }
  const id = randomUUID();
  const partner = role === "alex" ? "elena" : role;
  const room = (await q(
    "INSERT INTO demo_rooms (id, host_persona, expires_at, partner) VALUES ($1, $2, now() + make_interval(hours => $3), $4) RETURNING *",
    [id, storedPersona(role), roomHours(), partner]
  )).rows[0];
  const profiles = ["alex", partner].map(role => ({
    bio: "Private live demo persona.", languages: [], interests: [], ...PERSONAS[role],
    id: personaId(id, role), persona: storedPersona(role), looking_for: "everyone",
  }));
  const participants = profiles.map(p => p.id).sort();
  for (const p of catalogue) {
    if (p.key === partner) continue; // already in the room as a real chat partner
    const [city, languages, intention] = sampleDetails[p.key] ?? [p.city ?? null, p.languages ?? [], p.relationship_intention ?? null];
    profiles.push({
      ...p, id: `demo-${id}-showcase-${p.key}`,
      photos: showcasePhotos(p),
      city, languages, intention,
    });
  }
  await q(`INSERT INTO profiles (id, email, password, name, birthdate, gender, looking_for, bio, height_cm, interests, photos,
        city, languages, relationship_intention, is_online, is_demo, demo_room_id, demo_persona, email_verified_at, profile_completed_at)
      SELECT p.id, p.id || '@dateza.local', 'demo-login-only', p.name, p.birthdate, p.gender, p.looking_for, p.bio, p.height_cm,
        p.interests, p.photos, p.city, p.languages, p.intention, false, true, $1, p.persona, now(), now()
      FROM jsonb_to_recordset($2::jsonb) AS p(id text, name text, birthdate date, gender text, looking_for text,
        bio text, height_cm int, interests text[], photos text[], city text, languages text[], intention text, persona text)`,
    [id, JSON.stringify(profiles)]);
  await q(`INSERT INTO swipes (swiper_id, swipee_id, direction)
    SELECT profile.id, peer.id, 'like' FROM profiles profile CROSS JOIN unnest($2::varchar[]) peer(id)
    WHERE profile.demo_room_id = $1 AND profile.id <> peer.id`, [id, participants]);
  await q("INSERT INTO matches (id, user_a, user_b, expires_at) VALUES ($1, $2, $3, $4)",
    [matchId(id), ...participants, room.expires_at]);
  const ivyId = partner === "ivy" ? personaId(id, "ivy") : `demo-${id}-showcase-ivy`;
  for (const photo of [IVY_SAMPLE_PHOTO, IVY_PRIVATE_BEACH_PHOTO]) {
    const photoId = randomUUID();
    const stored = await objectStorage.putObject(objectStorage.buildObjectKey("private-photos", photoId), photo, { contentType: "image/png" });
    await q(
      "INSERT INTO private_photos (id, owner_id, content_type, data, bytes, storage_driver, storage_key, storage_sha256) VALUES ($1, $2, 'image/png', $3, $4, $5, $6, $7)",
      [photoId, ivyId, stored.inlineBytes, photo.length, stored.driver, stored.key, stored.sha256]
    );
  }
  return { room, user: await loadPersona(q, id, role) };
}

function endSockets(io, id) {
  if (!io) return;
  io.to(demoSocketRoom(id)).emit("demo_ended");
  io.in(demoSocketRoom(id)).disconnectSockets(true);
}

async function cleanupExpiredRooms(io) {
  const result = await db.query("DELETE FROM demo_rooms WHERE expires_at <= now() RETURNING id");
  for (const row of result.rows) endSockets(io, row.id);
  return result.rowCount;
}

router.get("/status", (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!config.demoLoginEnabled) return res.json({ enabled: false, personas: [] });
  const base = process.env.PUBLIC_BASE_URL?.replace(/\/$/, "") || `${req.protocol}://${req.get("host")}`;
  res.json({
    enabled: true,
    webOrigin: webOrigin(),
    personas: Object.entries(PERSONAS).map(([key, p]) => ({
      key, name: p.name, photo: base + p.photos[0], bio: "Start a private demo as " + key + ".",
    })),
  });
});

function enabled(req, res, next) {
  res.set("Cache-Control", "no-store");
  if (!config.demoLoginEnabled) return res.status(404).json({ error: "Live demo is turned off." });
  next();
}

router.post("/", enabled, invites, async (req, res) => {
  const role = req.body?.persona;
  if (typeof role !== "string" || !Object.hasOwn(PERSONAS, role)) return res.status(400).json({ error: "Choose Alex, Elena or Ivy." });
  try {
    const { room, user } = await db.withTransaction(q => createRoom(q, role));
    return sendDemo(res, room, user);
  } catch (err) {
    if (err.code === "demo_capacity_reached") {
      return res.status(503).json({ error: "Live demo is temporarily at capacity. Please try again shortly.", code: "demo_capacity_reached" });
    }
    logger.error("Demo room creation failed", err);
    return res.status(500).json({ error: "Could not start the demo. Try again." });
  }
});

router.get("/current", enabled, session.authenticateToken, async (req, res) => {
  try {
    const room = (await db.query("SELECT * FROM demo_rooms WHERE id = $1 AND expires_at > now()", [req.account.demo_room_id ?? null])).rows[0];
    if (!room) return unavailable(res);
    return res.json(roomInfo(room, req.account.demo_persona));
  } catch (err) {
    logger.error("Demo room lookup failed", err);
    return res.status(500).json({ error: "Could not load the demo." });
  }
});

router.post("/invite", enabled, session.authenticateToken, invites, async (req, res) => {
  const { demo_room_id, demo_persona } = req.account;
  if (!demo_room_id || !demo_persona) return hostOnly(res);
  try {
    const invite = randomBytes(32).toString("base64url");
    const updated = await db.query(
      "UPDATE demo_rooms SET invite_digest = $2 WHERE id = $1 AND host_persona = $3 AND expires_at > now() RETURNING id",
      [demo_room_id, digest(invite), demo_persona]
    );
    if (!updated.rowCount) return hostOnly(res);
    return res.json({ invite, webOrigin: webOrigin() });
  } catch (err) {
    logger.error("Demo invite creation failed", err);
    return res.status(500).json({ error: "Could not create a link." });
  }
});

router.post("/join", enabled, invites, async (req, res) => {
  const invite = req.body?.invite;
  if (!validInvite(invite)) return unavailable(res);
  try {
    const result = await db.withTransaction(async q => {
      const room = (await q(
        "UPDATE demo_rooms SET invite_digest = NULL WHERE invite_digest = $1 AND expires_at > now() RETURNING *",
        [digest(invite)]
      )).rows[0];
      if (!room) return null;
      const role = room.host_persona === "alex" ? room.partner : "alex";
      await q("UPDATE profiles SET token_version = token_version + 1 WHERE id = $1", [personaId(room.id, role)]);
      return { room, user: await loadPersona(q, room.id, role) };
    });
    if (!result) return unavailable(res);
    const io = req.app.get("socketio");
    emitToUsers(io, [result.user.id], "demo_ended");
    disconnectUser(io, result.user.id);
    return sendDemo(res, result.room, result.user);
  } catch (err) {
    logger.error("Demo invite redemption failed", err);
    return res.status(500).json({ error: "Could not join the demo." });
  }
});

router.post("/reset", enabled, session.authenticateToken, invites, async (req, res) => {
  const { demo_room_id, demo_persona } = req.account;
  if (!demo_room_id || !demo_persona) return hostOnly(res);
  try {
    const nextRoom = await db.withTransaction(async q => {
      const removed = await q(
        "DELETE FROM demo_rooms WHERE id = $1 AND host_persona = $2 AND expires_at > now() RETURNING partner",
        [demo_room_id, demo_persona]
      );
      if (!removed.rowCount) return null;
      return createRoom(q, personaIn(removed.rows[0], demo_persona));
    });
    if (!nextRoom) return hostOnly(res);
    endSockets(req.app.get("socketio"), demo_room_id);
    return sendDemo(res, nextRoom.room, nextRoom.user);
  } catch (err) {
    logger.error("Demo room reset failed", err);
    return res.status(500).json({ error: "Could not reset the demo." });
  }
});

module.exports = { router, demoSocketRoom, cleanupExpiredRooms };
