const config = require("./config");
config.validate(); // fail fast with a clear message if the deployment is misconfigured

const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const db = require("./db");
const logger = require("./logger");
const session = require("./session");
const { emitToUsers, userRoom } = require("./realtime");
const distributedState = require("./infra/distributedState");
const metrics = require("./infra/metrics");
const objectStorage = require("./infra/objectStorage");

const auth = require("./auth");
const accountSecurity = require("./accountSecurity");
const accountLifecycle = require("./accountLifecycle");
const recommendationEvents = require("./recommendationEvents");
const profiles = require("./profiles");
const swipes = require("./swipes");
const matches = require("./matches");
const demo = require("./demo");
const images = require("./images");
const media = require("./media");
const voiceNotes = require("./voiceNotes");
const transcription = require("./transcription");
const aiRoutes = require("./ai/routes");
const privatePhotos = require("./privatePhotos");
const encryptionKeys = require("./encryptionKeys");
const onboarding = require("./onboarding");
const oauth = require("./oauth");
const eligibility = require("./eligibility");
const safety = require("./safetyRoutes");
const riskEngine = require("./safety/riskEngine");
const notifications = require("./notifications/routes");
const callsRoutes = require("./calls/routes");
const { registerCallSignaling } = require("./calls/signaling");
const admin = require("./admin/routes");
const { activeMatch, findMatch } = require("./memberSafety");

const app = express();
const server = http.createServer(app);

// Behind a hosting proxy (Render), trust its X-Forwarded-* headers so rate limits
// apply per visitor instead of to everyone sharing the proxy's IP.
if (config.trustProxy) {
  app.set("trust proxy", config.trustProxy);
}

// Browsers from these origins may call the API and open sockets. Native apps send no
// Origin header and are not affected. Web sessions normally go through the Vercel
// same-origin proxy, so cookies never need cross-origin CORS.
// With no CORS_ORIGIN: development reflects any origin (so Expo web on localhost can use
// cookies); production allows any origin but never with credentials.
const devOpen = config.corsOpen && !config.isProduction;
const corsOptions = devOpen
  ? { origin: true, credentials: true }
  : config.corsOpen
  ? { origin: "*" }
  : {
      origin: (origin, cb) => cb(null, !origin || config.corsOrigins.includes(origin.replace(/\/$/, ""))),
      credentials: true,
    };

const io = new Server(server, {
  cors: devOpen
    ? { origin: true, credentials: true }
    : config.corsOpen
    ? { origin: "*" }
    : { origin: config.corsOrigins, credentials: true },
});
distributedState.attachSocketServer(io, userRoom);

app.disable("x-powered-by");
app.use(helmet());
app.use(cors(corsOptions));
app.use(metrics.requestContextMiddleware);

// Request log (request_id, method, path without query string, status, duration). Never bodies, tokens or PII.
app.use((req, res, next) => {
  if (req.path === "/healthz" || req.path === "/readyz" || req.path === "/metrics") return next();
  const start = process.hrtime.bigint();
  res.on("finish", () => {
    const ms = Number((process.hrtime.bigint() - start) / 1000000n);
    metrics.recordHttpRequest(req.method, req.originalUrl.split("?")[0], res.statusCode, ms);
    logger.info("request", {
      request_id: req.requestId,
      method: req.method,
      path: req.originalUrl.split("?")[0],
      status: res.statusCode,
      ms,
    });
  });
  next();
});

// Health: liveness (is the process up) and readiness (DB + optional Redis + storage + pool).
app.get("/healthz", (req, res) => res.status(200).json({ status: "ok", instance_id: distributedState.INSTANCE_ID }));
app.get("/readyz", async (req, res) => {
  const pool = db.getPoolStats();
  const [redisHealth, storageHealth] = await Promise.all([
    distributedState.pingRedis().catch(() => ({ configured: true, status: "degraded" })),
    objectStorage.checkStorageHealth().catch(() => ({ driver: "unknown", status: "degraded" })),
  ]);
  try {
    await db.ping();
    res.status(200).json({
      status: "ready",
      instance_id: distributedState.INSTANCE_ID,
      db: "ok",
      pool,
      redis: redisHealth,
      storage: storageHealth,
      metrics: metrics.getMetricsSnapshot(),
    });
  } catch (err) {
    logger.error("readiness check failed", err, { request_id: req.requestId });
    res.status(503).json({
      status: "unavailable",
      instance_id: distributedState.INSTANCE_ID,
      db: "error",
      pool,
      redis: redisHealth,
      storage: storageHealth,
    });
  }
});

// Prometheus metrics scrape endpoint (loopback-only unless METRICS_TOKEN is configured).
app.get("/metrics", async (req, res) => {
  const token = process.env.METRICS_TOKEN;
  const auth = req.headers.authorization || "";
  const ip = String(req.ip || req.socket?.remoteAddress || "");
  const isLoopback = ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
  if (token) {
    if (auth !== `Bearer ${token}`) return res.status(401).end("Unauthorized\n");
  } else if (!isLoopback) {
    return res.status(403).end("Forbidden\n");
  }
  let outboxDepth = null;
  try {
    const q = await db.query("SELECT status, COUNT(*)::int AS n FROM notification_outbox GROUP BY status");
    outboxDepth = Object.fromEntries(q.rows.map((r) => [r.status, r.n]));
  } catch {
    // Keep metrics scrape resilient even if DB is temporarily unreachable
  }
  res
    .status(200)
    .set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
    .send(metrics.renderPrometheus({ poolStats: db.getPoolStats(), outboxDepth }));
});

// Images: mounted before the global JSON parser because uploads need a larger
// body limit (the default is 100 KB). Has its own upload rate limit.
app.use("/api/images", images.router);
app.use("/api/media", media.router);
app.use("/api/voice/transcribe", transcription.router);
app.use("/api/voice", voiceNotes.router);
app.use("/api/ai/photo-quality", aiRoutes.photoQualityRouter);

app.use(express.json({ limit: "100kb" }));

// Static images (e.g. demo profile photos). The app runs on a different origin,
// so allow cross-origin loading, which helmet blocks by default.
// Only paths explicitly uploaded and verified in the public-asset manifest redirect.
// Private photo APIs are never included in this mapping.
const publicCdnManifestPath = path.join(__dirname, "data", "cloudinary-public-assets.json");
const publicCdnManifest = require("node:fs").existsSync(publicCdnManifestPath)
  ? require(publicCdnManifestPath) : {};
app.use("/public", (req, res, next) => {
  const cdnUrl = publicCdnManifest["/public" + req.path];
  if (!cdnUrl) return next();
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  return res.redirect(302, cdnUrl);
});
app.use(
  "/public",
  express.static(path.join(__dirname, "public"), {
    maxAge: "7d",
    setHeaders: (res) => res.setHeader("Cross-Origin-Resource-Policy", "cross-origin"),
  })
);

// General limit for the auth endpoints. Failed logins are limited much harder in auth.js.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: parseInt(process.env.AUTH_RATE_LIMIT, 10) || 100,
  message: { error: "Too many requests. Please try again after 15 minutes." },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use("/api/auth", authLimiter);

// General API rate limit
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: parseInt(process.env.API_RATE_LIMIT, 10) || 300,
  message: { error: "Too many requests. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use("/api", apiLimiter);

// Set socketio reference on app
app.set("socketio", io);

// Mount API endpoints
app.use("/api/auth/demo", demo.router); // One-tap live demo login (DEMO_LOGIN_ENABLED=true)
app.use("/api/auth", accountSecurity.router);
app.use("/api/auth", oauth.router); // Google sign-in: state + PKCE + one-time code exchange
app.use("/api/auth", auth.router);
app.use("/api/account", accountLifecycle.router);
app.use("/api/onboarding", onboarding.router);
app.use("/api/profiles", profiles);
app.use("/api/swipes", swipes);
app.use("/api/matches", matches);
app.use("/api/safety", safety.router);
app.use("/api/stories", media.storiesRouter);
app.use("/api/private-photos", privatePhotos.router);
app.use("/api/keys", encryptionKeys.router); // Public keys for end-to-end encrypted messages
app.use("/api/ai", aiRoutes.router); // AI communication & profile assistant (UPG-06)
app.use("/api/notifications", notifications.router); // Persistent Notification Center & Push Devices (UPG-08)
app.use("/api/calls", callsRoutes.router); // WebRTC Calling state machine, ICE config & history (UPG-09)
app.use("/api/admin", admin.router); // Staff only, with their own accounts and sessions

// Root test endpoint
app.get("/", (req, res) => {
  res.json({ message: "Dateza Node.js Express Backend is running." });
});

// Unknown API routes: JSON 404 (not an HTML page)
app.use("/api", (req, res) => {
  res.status(404).json({ error: "Not found" });
});

// Central error handler: never leaks internals to the client
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Malformed JSON body" });
  }
  if (err.type === "entity.too.large") {
    return res.status(413).json({ error: "Request body too large" });
  }
  logger.error("unhandled request error", err, { method: req.method, path: req.path });
  if (res.headersSent) return next(err);
  res.status(500).json({ error: "Internal server error" });
});

// Authenticate every socket connection. Web sends a one-time ticket, native sends its
// access token; the server accepts either (also via the Authorization header).
io.use(async (socket, next) => {
  const headerToken = socket.handshake.headers.authorization?.split(" ")[1];
  const credential = {
    ticket: socket.handshake.auth?.ticket,
    token: socket.handshake.auth?.token || headerToken,
  };

  if (!credential.ticket && !credential.token) {
    return next(new Error("Authentication token is missing"));
  }

  try {
    const { userId, account } = await session.authenticateSocket(credential);
    // Real-time messaging is a dating feature: only eligible members may connect (suspended, banned and
    // deleted accounts were already refused above).
    if (!eligibility.evaluate(account).eligible) return next(new Error("not_eligible"));
    socket.data.userId = userId;
    socket.data.tv = account.token_version ?? 0;
    socket.data.demoRoomId = account.demo_room_id;
    next();
  } catch (err) {
    next(new Error("Authentication token is invalid or expired"));
  }
});

// WebSocket Server Events
io.on("connection", (socket) => {
  logger.debug("socket connected", { socket: socket.id, user: socket.data.userId });

  // Every socket joins its owner's personal room. Chat events are delivered to
  // `user:<id>` rooms, so a client receives messages for all of its matches
  // (including brand-new ones) without having to join per-match rooms. A user can
  // have several sockets (web + phone) and all of them receive every event.
  socket.join(`user:${socket.data.userId}`);
  if (socket.data.demoRoomId) socket.join(demo.demoSocketRoom(socket.data.demoRoomId));

  const userId = socket.data.userId;
  const open = (socketCounts.get(userId) || 0) + 1;
  socketCounts.set(userId, open);
  metrics.setSocketsConnected(io.sockets.sockets.size);
  void distributedState.registerPresenceSocket(userId, socket.id).then((distCount) => {
    if (distCount === 1 || (distCount === null && open === 1)) void setPresence(userId, true);
  });

  registerCallSignaling(io, socket);

  // Legacy: per-match rooms. Kept so older clients keep working; new clients don't need them.
  socket.on("join_room", async (matchId) => {
    if (!matchId) return;
    try {
      // Re-check on every join: the account may have changed since the socket connected.
      if (typeof matchId !== "string" || matchId.length > 255) return;
      const { account, problem } = await session.loadSession({ id: socket.data.userId, tv: socket.data.tv });
      if (problem || !account || !eligibility.evaluate(account).eligible) return;
      if (!(await findMatch(db.query, matchId, socket.data.userId))) return;
      socket.join(matchId);
    } catch (err) {
      logger.error("join_room authorization check failed", err);
    }
  });

  // Leave a match chat room
  socket.on("leave_room", (matchId) => {
    if (matchId) socket.leave(matchId);
  });

  // Authorized, ephemeral, throttled, auto-expiring typing indicators (never persisted, zero content).
  socket.on("typing:start", async (payload) => {
    const matchId = typeof payload?.match_id === "string" ? payload.match_id.trim() : "";
    if (!matchId || matchId.length > 255) return;
    try {
      const key = `${userId}|${matchId}`;
      const now = Date.now();
      const prev = typingState.get(key);
      if (prev && now - prev.lastSentAt < TYPING_THROTTLE_MS) {
        // Still renew expiry timer without spamming the recipient
        clearTimeout(prev.timer);
        prev.timer = setTimeout(() => clearTypingKey(key, true), TYPING_TTL_MS);
        prev.timer.unref?.();
        return;
      }

      const { account, problem } = await session.loadSession({ id: userId, tv: socket.data.tv });
      if (problem || !account || !eligibility.evaluate(account).eligible) return;
      const match = await findMatch(db.query, matchId, userId);
      if (!match) return;

      const otherId = match.user_a === userId ? match.user_b : match.user_a;
      if (prev) clearTimeout(prev.timer);
      const timer = setTimeout(() => clearTypingKey(key, true), TYPING_TTL_MS);
      timer.unref?.();
      typingState.set(key, { timer, lastSentAt: now, otherId, matchId, userId });
      emitToUsers(io, [otherId], "typing:start", {
        match_id: matchId,
        user_id: userId,
        expires_in_ms: TYPING_TTL_MS,
      });
    } catch (err) {
      logger.warn("typing:start skipped", { err: err?.message });
    }
  });

  socket.on("typing:stop", async (payload) => {
    const matchId = typeof payload?.match_id === "string" ? payload.match_id.trim() : "";
    if (!matchId || matchId.length > 255) return;
    const key = `${userId}|${matchId}`;
    if (typingState.has(key)) {
      clearTypingKey(key, true);
      return;
    }
    try {
      const { account, problem } = await session.loadSession({ id: userId, tv: socket.data.tv });
      if (problem || !account || !eligibility.evaluate(account).eligible) return;
      const match = await findMatch(db.query, matchId, userId);
      if (!match) return;
      const otherId = match.user_a === userId ? match.user_b : match.user_a;
      emitToUsers(io, [otherId], "typing:stop", { match_id: matchId, user_id: userId });
    } catch (err) {
      logger.warn("typing:stop skipped", { err: err?.message });
    }
  });

  socket.on("disconnect", () => {
    logger.debug("socket disconnected", { socket: socket.id });
    metrics.setSocketsConnected(io.sockets.sockets.size);
    const remaining = (socketCounts.get(userId) || 1) - 1;
    if (remaining > 0) {
      socketCounts.set(userId, remaining);
    } else {
      socketCounts.delete(userId);
      clearAllTypingForUser(userId);
    }
    void distributedState.unregisterPresenceSocket(userId, socket.id).then((distRemaining) => {
      if (distRemaining === 0 || (distRemaining === null && remaining <= 0)) {
        void setPresence(userId, false);
      }
    });
  });
});

// ---- Ephemeral Typing State (in-memory only, never persisted) ---------------
const TYPING_THROTTLE_MS = Math.max(100, parseInt(process.env.TYPING_THROTTLE_MS, 10) || 800);
const TYPING_TTL_MS = Math.max(500, parseInt(process.env.TYPING_TTL_MS, 10) || 5000);
const typingState = new Map(); // `${userId}|${matchId}` -> { timer, lastSentAt, otherId, matchId, userId }

function clearTypingKey(key, notify = true) {
  const entry = typingState.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  typingState.delete(key);
  if (notify) {
    emitToUsers(io, [entry.otherId], "typing:stop", { match_id: entry.matchId, user_id: entry.userId });
  }
}

function clearAllTypingForUser(userId) {
  const prefix = `${userId}|`;
  for (const key of [...typingState.keys()]) {
    if (key.startsWith(prefix)) clearTypingKey(key, true);
  }
}

// ---- Presence ---------------------------------------------------------------
// A user is online while at least one of their sockets is connected (phone + web both
// count). Changes are sent only to that user's matches, never broadcast to everyone.
// Counts live in memory: correct for a single backend instance (see README).
const socketCounts = new Map(); // userId -> open sockets

async function setPresence(userId, online) {
  try {
    const pref = await db.query("SELECT privacy_settings FROM profiles WHERE id = $1", [userId]);
    const showOnline = pref.rows[0]?.privacy_settings?.show_online_status !== false;
    const effectiveOnline = online && showOnline;
    await db.query("UPDATE profiles SET is_online = $2 WHERE id = $1", [userId, effectiveOnline]);
    const partners = await db.query(
      `SELECT CASE WHEN user_a = $1 THEN user_b ELSE user_a END AS id FROM matches m WHERE (user_a = $1 OR user_b = $1) AND ${activeMatch("m")}`,
      [userId]
    );
    emitToUsers(io, partners.rows.map((r) => r.id), "status_change", { userId, is_online: effectiveOnline });
  } catch (err) {
    logger.error("presence update failed", err);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Creates tables with a few retries (the database may be waking up), then listens.
// If it still fails the process exits so the host restarts it, rather than serving a
// half-working API.
const startServer = async () => {
  for (let attempt = 1; ; attempt++) {
    try {
      await db.initDb();
      break;
    } catch (err) {
      logger.error(`database initialization failed (attempt ${attempt}/4)`, err);
      if (attempt >= 4) process.exit(1);
      await sleep(2000 * attempt);
    }
  }
  try {
    await db.query("UPDATE profiles SET is_online = false WHERE is_online");
  } catch (err) {
    logger.error("could not reset presence flags", err);
  }
  const cleanup = async () => {
    await demo.cleanupExpiredRooms(io).catch(err => logger.error("Demo expiry cleanup failed", err));
    await media.cleanupExpiredMedia(io).catch(err => logger.error("Media expiry cleanup failed", err));
    await voiceNotes.cleanupExpiredVoiceNotes(io).catch(err => logger.error("Voice note expiry cleanup failed", err));
    await privatePhotos.purgeReviewedPhotos().catch(err => logger.error("Private photo cleanup failed", err));
    await accountLifecycle.purgeExpiredDeletions(io).catch(err => logger.error("Account deletion purge failed", err));
    await recommendationEvents.purgeExpiredRecommendationEvents().catch(err => logger.error("Recommendation event cleanup failed", err));
    await riskEngine.cleanupExpiredRiskSignals().catch(err => logger.error("Risk signal cleanup failed", err));
  };
  await distributedState.initDistributedState({ io }).catch((err) => {
    logger.warn("distributed state startup degraded to single-instance mode", { err: err?.message });
  });
  await cleanup();
  setInterval(cleanup, 30000).unref();
  server.listen(config.port, () => {
    logger.info("server listening", { port: config.port, production: config.isProduction, instance_id: distributedState.INSTANCE_ID });
  });
};

// Graceful shutdown: stop taking connections, let sockets close, release Redis & DB pool.
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("shutting down", { signal });
  const force = setTimeout(() => process.exit(1), 10000);
  force.unref();
  try {
    await new Promise((resolve) => io.close(resolve)); // also closes the HTTP server
    await distributedState.closeDistributedState();
    await db.close();
    process.exit(0);
  } catch (err) {
    logger.error("error during shutdown", err);
    process.exit(1);
  }
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("unhandledRejection", (err) => logger.error("unhandled promise rejection", err));

if (require.main === module) {
  startServer();
}

module.exports = { app, server, io, startServer };
