// UPG-10: Lightweight, zero-dependency RESP2 Redis client (`redis://` and `rediss://`).
// Supports atomic KV/Set/TTL commands and dedicated Pub/Sub subscriber connections with
// bounded automatic reconnect and clean outage degradation (never crashes the web process).

const net = require("node:net");
const tls = require("node:tls");
const EventEmitter = require("node:events");
const logger = require("../logger");

function encodeCommand(args) {
  let out = `*${args.length}\r\n`;
  for (const arg of args) {
    const buf = Buffer.isBuffer(arg) ? arg : Buffer.from(String(arg), "utf8");
    out += `$${buf.length}\r\n${buf.toString("binary")}\r\n`;
  }
  return Buffer.from(out, "binary");
}

function parseRespBuffer(buf, offset = 0) {
  if (offset >= buf.length) return null;
  const prefix = String.fromCharCode(buf[offset]);
  const crlf = buf.indexOf("\r\n", offset);
  if (crlf === -1) return null;

  if (prefix === "+" || prefix === "-" || prefix === ":") {
    const line = buf.toString("utf8", offset + 1, crlf);
    const next = crlf + 2;
    if (prefix === "+") return { value: line, next };
    if (prefix === "-") return { error: new Error(line), next };
    return { value: parseInt(line, 10), next };
  }

  if (prefix === "$") {
    const len = parseInt(buf.toString("utf8", offset + 1, crlf), 10);
    const bodyStart = crlf + 2;
    if (len === -1) return { value: null, next: bodyStart };
    if (buf.length < bodyStart + len + 2) return null;
    const value = buf.toString("utf8", bodyStart, bodyStart + len);
    return { value, next: bodyStart + len + 2 };
  }

  if (prefix === "*") {
    const count = parseInt(buf.toString("utf8", offset + 1, crlf), 10);
    let cursor = crlf + 2;
    if (count === -1) return { value: null, next: cursor };
    const arr = [];
    for (let i = 0; i < count; i++) {
      const item = parseRespBuffer(buf, cursor);
      if (!item) return null;
      if (item.error) return { error: item.error, next: item.next };
      arr.push(item.value);
      cursor = item.next;
    }
    return { value: arr, next: cursor };
  }

  return { error: new Error(`Unsupported RESP prefix: ${prefix}`), next: crlf + 2 };
}

function parseRedisUrl(urlStr) {
  const u = new URL(urlStr);
  const useTls = u.protocol === "rediss:";
  const host = u.hostname || "127.0.0.1";
  const port = parseInt(u.port, 10) || 6379;
  const password = u.password ? decodeURIComponent(u.password) : null;
  const username = u.username ? decodeURIComponent(u.username) : null;
  const dbIndex = u.pathname && u.pathname.length > 1 ? parseInt(u.pathname.slice(1), 10) : 0;
  return { useTls, host, port, password, username, dbIndex: Number.isInteger(dbIndex) ? dbIndex : 0 };
}

class RedisConnection extends EventEmitter {
  constructor(urlStr, { subscriber = false, commandTimeoutMs = 2000 } = {}) {
    super();
    this.opts = parseRedisUrl(urlStr);
    this.subscriber = subscriber;
    this.commandTimeoutMs = commandTimeoutMs;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.queue = [];
    this.subscriptions = new Set();
    this.connected = false;
    this.closed = false;
    this.reconnectTimer = null;
    this.reconnectAttempt = 0;
  }

  connect() {
    if (this.closed) return Promise.resolve(false);
    if (this.connected && this.socket) return Promise.resolve(true);

    return new Promise((resolve) => {
      let settled = false;
      const done = (ok) => {
        if (!settled) {
          settled = true;
          resolve(ok);
        }
      };

      const onConnect = async () => {
        this.reconnectAttempt = 0;
        this.connected = true;
        try {
          if (this.opts.password) {
            const authArgs = this.opts.username
              ? ["AUTH", this.opts.username, this.opts.password]
              : ["AUTH", this.opts.password];
            await this.sendRaw(authArgs);
          }
          if (this.opts.dbIndex > 0) {
            await this.sendRaw(["SELECT", String(this.opts.dbIndex)]);
          }
          if (this.subscriber && this.subscriptions.size > 0) {
            for (const ch of this.subscriptions) {
              this.socket?.write(encodeCommand(["SUBSCRIBE", ch]));
            }
          }
          this.emit("ready");
          done(true);
        } catch (err) {
          logger.warn("redis handshake failed", { err: err?.message });
          this.socket?.destroy();
          done(false);
        }
      };

      const sock = this.opts.useTls
        ? tls.connect({ host: this.opts.host, port: this.opts.port, servername: this.opts.host }, onConnect)
        : net.createConnection({ host: this.opts.host, port: this.opts.port }, onConnect);
      this.socket = sock;
      sock.setNoDelay(true);

      sock.on("data", (chunk) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        this.drainBuffer();
      });

      sock.on("error", (err) => {
        this.connected = false;
        this.rejectPending(err);
        done(false);
      });

      sock.on("close", () => {
        const wasConnected = this.connected;
        this.connected = false;
        this.socket = null;
        this.buffer = Buffer.alloc(0);
        this.rejectPending(new Error("Redis connection closed"));
        if (wasConnected) this.emit("disconnect");
        done(false);
        this.scheduleReconnect();
      });
    });
  }

  scheduleReconnect() {
    if (this.closed || this.reconnectTimer) return;
    const delay = Math.min(10_000, 250 * Math.pow(2, Math.min(this.reconnectAttempt, 6)));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  rejectPending(err) {
    while (this.queue.length > 0) {
      const item = this.queue.shift();
      clearTimeout(item.timer);
      item.reject(err);
    }
  }

  drainBuffer() {
    while (this.buffer.length > 0) {
      const parsed = parseRespBuffer(this.buffer, 0);
      if (!parsed) break;
      this.buffer = this.buffer.subarray(parsed.next);

      // Pub/Sub push frame: ["message", channel, payload]
      if (this.subscriber && Array.isArray(parsed.value)) {
        const [kind, channel, payload] = parsed.value;
        if (kind === "message" && typeof channel === "string") {
          this.emit("message", channel, payload);
          continue;
        }
        if (kind === "subscribe" || kind === "unsubscribe") {
          continue;
        }
      }

      const pending = this.queue.shift();
      if (pending) {
        clearTimeout(pending.timer);
        if (parsed.error) pending.reject(parsed.error);
        else pending.resolve(parsed.value);
      }
    }
  }

  sendRaw(args) {
    if (!this.socket || !this.connected) {
      return Promise.reject(new Error("Redis is not connected"));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.queue.findIndex((q) => q.timer === timer);
        if (idx >= 0) this.queue.splice(idx, 1);
        reject(new Error(`Redis command timeout (${args[0]})`));
      }, this.commandTimeoutMs);
      timer.unref?.();
      this.queue.push({ resolve, reject, timer });
      this.socket.write(encodeCommand(args));
    });
  }

  async command(...args) {
    if (!this.connected) throw new Error("Redis is not connected");
    return this.sendRaw(args);
  }

  async subscribe(channel) {
    this.subscriptions.add(channel);
    if (this.connected && this.socket) {
      this.socket.write(encodeCommand(["SUBSCRIBE", channel]));
    }
  }

  close() {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.rejectPending(new Error("Redis client closed"));
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.destroy();
      this.socket = null;
    }
    this.connected = false;
  }
}

/**
 * Minimal in-memory RESP2 TCP server strictly for isolated local integration tests
 * (verifies real TCP multi-instance pub/sub, atomic SET NX PX, and Redis outage recovery).
 */
function createTestRedisServer() {
  const kv = new Map(); // key -> { value, expiresAt }
  const sets = new Map(); // key -> { set: Set, expiresAt }
  const subs = new Map(); // channel -> Set<socket>

  const isExpired = (entry) => entry && entry.expiresAt && Date.now() >= entry.expiresAt;
  const encodeSimple = (s) => `+${s}\r\n`;
  const encodeInt = (n) => `:${n}\r\n`;
  const encodeBulk = (s) => (s === null || s === undefined ? "$-1\r\n" : `$${Buffer.byteLength(s)}\r\n${s}\r\n`);
  const encodeArray = (items) => `*${items.length}\r\n` + items.map((x) => encodeBulk(String(x))).join("");

  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    const myChannels = new Set();
    socket.on("error", () => {
      // Ignore client RST (ECONNRESET) when peer instances terminate abruptly
    });

    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length > 0) {
        const parsed = parseRespBuffer(buf, 0);
        if (!parsed) break;
        buf = buf.subarray(parsed.next);
        if (!Array.isArray(parsed.value) || parsed.value.length === 0) continue;

        const cmd = String(parsed.value[0]).toUpperCase();
        const args = parsed.value.slice(1);

        if (cmd === "PING") {
          socket.write(encodeSimple("PONG"));
        } else if (cmd === "AUTH" || cmd === "SELECT") {
          socket.write(encodeSimple("OK"));
        } else if (cmd === "SET") {
          const [key, val, ...rest] = args;
          let px = null;
          let nx = false;
          for (let i = 0; i < rest.length; i++) {
            const flag = String(rest[i]).toUpperCase();
            if (flag === "PX" && rest[i + 1]) {
              px = parseInt(rest[i + 1], 10);
              i += 1;
            } else if (flag === "NX") {
              nx = true;
            }
          }
          const existing = kv.get(key);
          if (existing && isExpired(existing)) kv.delete(key);
          if (nx && kv.has(key)) {
            socket.write(encodeBulk(null));
          } else {
            kv.set(key, { value: String(val), expiresAt: px ? Date.now() + px : null });
            socket.write(encodeSimple("OK"));
          }
        } else if (cmd === "GET") {
          const entry = kv.get(args[0]);
          if (!entry || isExpired(entry)) {
            kv.delete(args[0]);
            socket.write(encodeBulk(null));
          } else {
            socket.write(encodeBulk(entry.value));
          }
        } else if (cmd === "GETDEL") {
          const entry = kv.get(args[0]);
          kv.delete(args[0]);
          socket.write(!entry || isExpired(entry) ? encodeBulk(null) : encodeBulk(entry.value));
        } else if (cmd === "DEL") {
          let removed = 0;
          for (const k of args) {
            if (kv.delete(k)) removed += 1;
            if (sets.delete(k)) removed += 1;
          }
          socket.write(encodeInt(removed));
        } else if (cmd === "SADD") {
          const [key, ...members] = args;
          let entry = sets.get(key);
          if (!entry || isExpired(entry)) {
            entry = { set: new Set(), expiresAt: null };
            sets.set(key, entry);
          }
          let added = 0;
          for (const m of members) {
            if (!entry.set.has(m)) {
              entry.set.add(m);
              added += 1;
            }
          }
          socket.write(encodeInt(added));
        } else if (cmd === "SREM") {
          const [key, ...members] = args;
          const entry = sets.get(key);
          let removed = 0;
          if (entry && !isExpired(entry)) {
            for (const m of members) {
              if (entry.set.delete(m)) removed += 1;
            }
          }
          socket.write(encodeInt(removed));
        } else if (cmd === "SCARD") {
          const entry = sets.get(args[0]);
          if (!entry || isExpired(entry)) {
            sets.delete(args[0]);
            socket.write(encodeInt(0));
          } else {
            socket.write(encodeInt(entry.set.size));
          }
        } else if (cmd === "EXPIRE") {
          const [key, sec] = args;
          const exp = Date.now() + parseInt(sec, 10) * 1000;
          const e1 = kv.get(key);
          const e2 = sets.get(key);
          if (e1) {
            e1.expiresAt = exp;
            socket.write(encodeInt(1));
          } else if (e2) {
            e2.expiresAt = exp;
            socket.write(encodeInt(1));
          } else {
            socket.write(encodeInt(0));
          }
        } else if (cmd === "SUBSCRIBE") {
          for (const ch of args) {
            if (!subs.has(ch)) subs.set(ch, new Set());
            subs.get(ch).add(socket);
            myChannels.add(ch);
            socket.write(`*3\r\n$9\r\nsubscribe\r\n${encodeBulk(ch)}:${myChannels.size}\r\n`);
          }
        } else if (cmd === "PUBLISH") {
          const [ch, payload] = args;
          const receivers = subs.get(ch);
          let count = 0;
          if (receivers) {
            const frame = encodeArray(["message", ch, payload]);
            for (const target of receivers) {
              if (!target.destroyed) {
                target.write(frame);
                count += 1;
              }
            }
          }
          socket.write(encodeInt(count));
        } else {
          socket.write(`-ERR unknown command '${cmd}'\r\n`);
        }
      }
    });

    socket.on("close", () => {
      for (const ch of myChannels) {
        const set = subs.get(ch);
        if (set) {
          set.delete(socket);
          if (set.size === 0) subs.delete(ch);
        }
      }
    });
  });

  const sockets = new Set();
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });

  return {
    server,
    start: () =>
      new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
          resolve(`redis://127.0.0.1:${server.address().port}`);
        });
      }),
    stop: () =>
      new Promise((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

module.exports = {
  encodeCommand,
  parseRespBuffer,
  parseRedisUrl,
  RedisConnection,
  createTestRedisServer,
};
