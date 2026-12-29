// UPG-10: Distributed Realtime State (Redis-backed when REDIS_URL is configured;
// clean single-instance fallback when unset or during a transient Redis outage).
//
// Coordinates:
//  1. Atomic one-time Socket.IO ticket consumption (`SET NX PX`) across instances
//  2. Multi-instance Socket.IO event & disconnect backplane via Redis Pub/Sub
//  3. Multi-device, TTL-expiring distributed presence across instances

const crypto = require("node:crypto");
const logger = require("../logger");
const { RedisConnection } = require("./redisClient");
const metrics = require("./metrics");

const BACKPLANE_CHANNEL = "dateza:rt:v1";
const PRESENCE_TTL_SECONDS = 120;

const INSTANCE_ID = process.env.INSTANCE_ID || process.env.RENDER_INSTANCE_ID || `inst-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;

let cmdClient = null;
let subClient = null;
let configuredUrl = null;
let boundIo = null;
let localUserRoom = (id) => `user:${id}`;

// Local fallback stores for single-instance mode or degraded Redis outage
const localUsedTickets = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [jti, exp] of localUsedTickets) {
    if (exp < now) localUsedTickets.delete(jti);
  }
}, 60_000).unref();

async function initDistributedState({ redisUrl = process.env.REDIS_URL, io = null } = {}) {
  if (io) boundIo = io;
  if (!redisUrl) return { mode: "single_instance", connected: false };

  if (configuredUrl === redisUrl && cmdClient && subClient) {
    return { mode: "redis", connected: cmdClient.connected };
  }
  await closeDistributedState();
  configuredUrl = redisUrl;

  cmdClient = new RedisConnection(redisUrl, { subscriber: false });
  subClient = new RedisConnection(redisUrl, { subscriber: true });

  subClient.on("message", (channel, rawPayload) => {
    if (channel !== BACKPLANE_CHANNEL || !boundIo) return;
    try {
      const msg = JSON.parse(rawPayload);
      if (!msg || msg.origin === INSTANCE_ID) return; // Already applied locally
      metrics.recordBackplaneEvent("received", msg.op || "unknown");
      if (msg.op === "emit" && Array.isArray(msg.userIds) && msg.event) {
        let target = boundIo;
        for (const id of msg.userIds) {
          if (id) target = target.to(localUserRoom(id));
        }
        target.emit(msg.event, msg.payload);
      } else if (msg.op === "disconnect" && msg.userId) {
        boundIo.in(localUserRoom(msg.userId)).disconnectSockets(true);
      }
    } catch (err) {
      logger.warn("invalid backplane message ignored", { err: err?.message });
    }
  });

  const [cmdOk, subOk] = await Promise.all([cmdClient.connect(), subClient.connect()]);
  if (subOk) {
    await subClient.subscribe(BACKPLANE_CHANNEL);
  }
  logger.info("distributed state initialized", {
    instanceId: INSTANCE_ID,
    mode: "redis",
    cmdConnected: cmdOk,
    subConnected: subOk,
  });
  return { mode: "redis", connected: cmdOk && subOk };
}

function attachSocketServer(io, userRoomFn) {
  boundIo = io;
  if (typeof userRoomFn === "function") localUserRoom = userRoomFn;
}

/**
 * Atomically marks a one-time socket ticket `jti` as consumed.
 * Returns `true` ONLY on the very first consumption across all instances; `false` on replay.
 */
async function consumeSocketTicketOnce(jti, ttlMs) {
  const safeTtl = Math.max(1000, Math.min(300_000, Number(ttlMs) || 30_000));
  if (cmdClient && cmdClient.connected) {
    try {
      const res = await cmdClient.command("SET", `dateza:ticket:${jti}`, "1", "PX", String(safeTtl), "NX");
      return res === "OK";
    } catch (err) {
      logger.warn("redis ticket check degraded to local memory", { err: err?.message });
      metrics.recordRedisError("ticket_consume");
    }
  }
  if (localUsedTickets.has(jti)) return false;
  localUsedTickets.set(jti, Date.now() + safeTtl);
  return true;
}

/**
 * Publishes a cross-instance Socket.IO emit so peers connected to other instances receive it.
 */
function publishEmitToUsers(userIds, event, payload) {
  if (!cmdClient || !cmdClient.connected || !userIds || userIds.length === 0) return;
  const frame = JSON.stringify({
    origin: INSTANCE_ID,
    op: "emit",
    userIds,
    event,
    payload,
  });
  metrics.recordBackplaneEvent("published", "emit");
  cmdClient.command("PUBLISH", BACKPLANE_CHANNEL, frame).catch((err) => {
    metrics.recordRedisError("publish_emit");
    logger.warn("redis backplane emit failed", { err: err?.message });
  });
}

function publishDisconnectUser(userId) {
  if (!cmdClient || !cmdClient.connected || !userId) return;
  const frame = JSON.stringify({
    origin: INSTANCE_ID,
    op: "disconnect",
    userId,
  });
  metrics.recordBackplaneEvent("published", "disconnect");
  cmdClient.command("PUBLISH", BACKPLANE_CHANNEL, frame).catch((err) => {
    metrics.recordRedisError("publish_disconnect");
    logger.warn("redis backplane disconnect failed", { err: err?.message });
  });
}

// ---- Distributed multi-device presence with TTL expiry ------------------------------

async function registerPresenceSocket(userId, socketId) {
  if (!cmdClient || !cmdClient.connected) return null;
  const key = `dateza:presence:${userId}`;
  const member = `${INSTANCE_ID}:${socketId}`;
  try {
    await cmdClient.command("SADD", key, member);
    await cmdClient.command("EXPIRE", key, String(PRESENCE_TTL_SECONDS));
    const count = await cmdClient.command("SCARD", key);
    return Number(count) || 1;
  } catch (err) {
    metrics.recordRedisError("presence_register");
    logger.warn("redis presence register degraded", { err: err?.message });
    return null;
  }
}

async function unregisterPresenceSocket(userId, socketId) {
  if (!cmdClient || !cmdClient.connected) return null;
  const key = `dateza:presence:${userId}`;
  const member = `${INSTANCE_ID}:${socketId}`;
  try {
    await cmdClient.command("SREM", key, member);
    const count = await cmdClient.command("SCARD", key);
    return Number(count) || 0;
  } catch (err) {
    metrics.recordRedisError("presence_unregister");
    logger.warn("redis presence unregister degraded", { err: err?.message });
    return null;
  }
}

async function refreshPresenceKey(userId) {
  if (!cmdClient || !cmdClient.connected) return;
  try {
    await cmdClient.command("EXPIRE", `dateza:presence:${userId}`, String(PRESENCE_TTL_SECONDS));
  } catch {
    // Non-fatal
  }
}

async function pingRedis() {
  if (!configuredUrl) return { configured: false, status: "disabled" };
  if (!cmdClient || !cmdClient.connected) return { configured: true, status: "degraded" };
  try {
    const t0 = Date.now();
    const pong = await cmdClient.command("PING");
    return { configured: true, status: pong === "PONG" ? "ok" : "degraded", latency_ms: Date.now() - t0 };
  } catch {
    return { configured: true, status: "degraded" };
  }
}

async function closeDistributedState() {
  if (cmdClient) {
    cmdClient.close();
    cmdClient = null;
  }
  if (subClient) {
    subClient.close();
    subClient = null;
  }
  configuredUrl = null;
}

module.exports = {
  INSTANCE_ID,
  BACKPLANE_CHANNEL,
  PRESENCE_TTL_SECONDS,
  initDistributedState,
  attachSocketServer,
  consumeSocketTicketOnce,
  publishEmitToUsers,
  publishDisconnectUser,
  registerPresenceSocket,
  unregisterPresenceSocket,
  refreshPresenceKey,
  pingRedis,
  closeDistributedState,
};
