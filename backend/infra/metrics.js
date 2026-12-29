// UPG-10: Privacy-safe Observability, Request Correlation IDs, and Prometheus Metrics.
// Never records private message content, tokens, recovery codes, encryption keys, or PII.

const crypto = require("node:crypto");

const LATENCY_BUCKETS_MS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000];
const UUID_SEGMENT_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const MATCH_SEGMENT_RE = /match_[0-9a-zA-Z_-]+/g;
const NUM_SEGMENT_RE = /\/\d+(?=\/|$)/g;

const state = {
  startedAtMs: Date.now(),
  socketsConnected: 0,
  httpRequests: new Map(), // "METHOD|route|statusClass" -> count
  httpLatencyBuckets: new Map(), // "METHOD|route" -> { counts: number[], sum: number, count: number }
  aiRequests: new Map(), // "feature|status" -> count
  aiLatencyMsSum: 0,
  aiLatencyCount: 0,
  mediaOps: new Map(), // "driver|op|status" -> count
  mediaBytes: new Map(), // "driver|op" -> bytes
  workerJobs: new Map(), // "job|status" -> count
  backplaneEvents: new Map(), // "dir|op" -> count
  redisErrors: new Map(), // "op" -> count
  notificationFailures: 0,
};

function normalizeRoutePath(rawPath) {
  const clean = String(rawPath || "/").split("?")[0];
  return clean
    .replace(UUID_SEGMENT_RE, ":id")
    .replace(MATCH_SEGMENT_RE, ":matchId")
    .replace(NUM_SEGMENT_RE, "/:num");
}

function incMap(map, key, by = 1) {
  map.set(key, (map.get(key) || 0) + by);
}

function recordHttpRequest(method, path, statusCode, durationMs) {
  const route = normalizeRoutePath(path);
  const statusClass = `${Math.floor((Number(statusCode) || 500) / 100)}xx`;
  incMap(state.httpRequests, `${method}|${route}|${statusClass}`);

  const hKey = `${method}|${route}`;
  let hist = state.httpLatencyBuckets.get(hKey);
  if (!hist) {
    hist = { counts: new Array(LATENCY_BUCKETS_MS.length + 1).fill(0), sum: 0, count: 0 };
    state.httpLatencyBuckets.set(hKey, hist);
  }
  const ms = Math.max(0, Number(durationMs) || 0);
  hist.sum += ms;
  hist.count += 1;
  for (let i = 0; i < LATENCY_BUCKETS_MS.length; i++) {
    if (ms <= LATENCY_BUCKETS_MS[i]) hist.counts[i] += 1;
  }
  hist.counts[LATENCY_BUCKETS_MS.length] += 1;
}

function setSocketsConnected(count) {
  state.socketsConnected = Math.max(0, Number(count) || 0);
}

function recordAiRequest(feature, status, durationMs = 0) {
  incMap(state.aiRequests, `${feature || "unknown"}|${status || "ok"}`);
  state.aiLatencyMsSum += Math.max(0, Number(durationMs) || 0);
  state.aiLatencyCount += 1;
}

function recordMediaOp(driver, op, status, bytes = 0) {
  incMap(state.mediaOps, `${driver || "postgres"}|${op}|${status}`);
  if (bytes > 0) incMap(state.mediaBytes, `${driver || "postgres"}|${op}`, bytes);
}

function recordWorkerJob(jobName, status) {
  incMap(state.workerJobs, `${jobName}|${status}`);
}

function recordBackplaneEvent(direction, op) {
  incMap(state.backplaneEvents, `${direction}|${op}`);
}

function recordRedisError(op) {
  incMap(state.redisErrors, op || "unknown");
}

function recordNotificationFailure() {
  state.notificationFailures += 1;
}

function requestContextMiddleware(req, res, next) {
  const incoming = typeof req.headers["x-request-id"] === "string" ? req.headers["x-request-id"].trim() : "";
  const validIncoming = incoming && /^[a-zA-Z0-9._-]{8,64}$/.test(incoming) ? incoming : null;
  req.requestId = validIncoming || crypto.randomUUID();
  res.setHeader("X-Request-Id", req.requestId);
  next();
}

function escapeLabel(v) {
  return String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "");
}

function renderPrometheus({ poolStats = null, outboxDepth = null } = {}) {
  const lines = [];
  const mem = process.memoryUsage();

  lines.push("# HELP dateza_uptime_seconds Backend process uptime in seconds");
  lines.push("# TYPE dateza_uptime_seconds gauge");
  lines.push(`dateza_uptime_seconds ${((Date.now() - state.startedAtMs) / 1000).toFixed(2)}`);

  lines.push("# HELP process_resident_memory_bytes Resident set size in bytes");
  lines.push("# TYPE process_resident_memory_bytes gauge");
  lines.push(`process_resident_memory_bytes ${mem.rss}`);

  lines.push("# HELP nodejs_heap_used_bytes Node.js V8 heap used bytes");
  lines.push("# TYPE nodejs_heap_used_bytes gauge");
  lines.push(`nodejs_heap_used_bytes ${mem.heapUsed}`);

  lines.push("# HELP dateza_sockets_connected Active Socket.IO connections on this instance");
  lines.push("# TYPE dateza_sockets_connected gauge");
  lines.push(`dateza_sockets_connected ${state.socketsConnected}`);

  if (poolStats) {
    lines.push("# HELP dateza_pg_pool_connections PostgreSQL connection pool counts");
    lines.push("# TYPE dateza_pg_pool_connections gauge");
    lines.push(`dateza_pg_pool_connections{state="total"} ${poolStats.total}`);
    lines.push(`dateza_pg_pool_connections{state="idle"} ${poolStats.idle}`);
    lines.push(`dateza_pg_pool_connections{state="waiting"} ${poolStats.waiting}`);
  }

  if (outboxDepth) {
    lines.push("# HELP dateza_notification_outbox_depth Persistent notification outbox row counts by status");
    lines.push("# TYPE dateza_notification_outbox_depth gauge");
    for (const [status, count] of Object.entries(outboxDepth)) {
      lines.push(`dateza_notification_outbox_depth{status="${escapeLabel(status)}"} ${Number(count) || 0}`);
    }
  }

  lines.push("# HELP dateza_notification_failures_total Notification delivery failures observed in process");
  lines.push("# TYPE dateza_notification_failures_total counter");
  lines.push(`dateza_notification_failures_total ${state.notificationFailures}`);

  lines.push("# HELP dateza_http_requests_total Total HTTP requests by method, normalized route, and status class");
  lines.push("# TYPE dateza_http_requests_total counter");
  for (const [key, count] of state.httpRequests) {
    const [method, route, statusClass] = key.split("|");
    lines.push(
      `dateza_http_requests_total{method="${escapeLabel(method)}",route="${escapeLabel(route)}",status="${escapeLabel(statusClass)}"} ${count}`
    );
  }

  lines.push("# HELP dateza_http_request_duration_ms HTTP request latency histogram in milliseconds");
  lines.push("# TYPE dateza_http_request_duration_ms histogram");
  for (const [key, hist] of state.httpLatencyBuckets) {
    const [method, route] = key.split("|");
    const base = `method="${escapeLabel(method)}",route="${escapeLabel(route)}"`;
    for (let i = 0; i < LATENCY_BUCKETS_MS.length; i++) {
      lines.push(`dateza_http_request_duration_ms_bucket{${base},le="${LATENCY_BUCKETS_MS[i]}"} ${hist.counts[i]}`);
    }
    lines.push(`dateza_http_request_duration_ms_bucket{${base},le="+Inf"} ${hist.counts[LATENCY_BUCKETS_MS.length]}`);
    lines.push(`dateza_http_request_duration_ms_sum{${base}} ${hist.sum.toFixed(2)}`);
    lines.push(`dateza_http_request_duration_ms_count{${base}} ${hist.count}`);
  }

  lines.push("# HELP dateza_ai_requests_total AI assistant requests by feature and status");
  lines.push("# TYPE dateza_ai_requests_total counter");
  for (const [key, count] of state.aiRequests) {
    const [feature, status] = key.split("|");
    lines.push(`dateza_ai_requests_total{feature="${escapeLabel(feature)}",status="${escapeLabel(status)}"} ${count}`);
  }

  lines.push("# HELP dateza_media_ops_total Media storage operations by driver, op, and status");
  lines.push("# TYPE dateza_media_ops_total counter");
  for (const [key, count] of state.mediaOps) {
    const [driver, op, status] = key.split("|");
    lines.push(`dateza_media_ops_total{driver="${escapeLabel(driver)}",op="${escapeLabel(op)}",status="${escapeLabel(status)}"} ${count}`);
  }

  lines.push("# HELP dateza_worker_jobs_total Background worker job runs by job and status");
  lines.push("# TYPE dateza_worker_jobs_total counter");
  for (const [key, count] of state.workerJobs) {
    const [job, status] = key.split("|");
    lines.push(`dateza_worker_jobs_total{job="${escapeLabel(job)}",status="${escapeLabel(status)}"} ${count}`);
  }

  lines.push("# HELP dateza_backplane_events_total Cross-instance realtime pub/sub events");
  lines.push("# TYPE dateza_backplane_events_total counter");
  for (const [key, count] of state.backplaneEvents) {
    const [dir, op] = key.split("|");
    lines.push(`dateza_backplane_events_total{direction="${escapeLabel(dir)}",op="${escapeLabel(op)}"} ${count}`);
  }

  lines.push("# HELP dateza_redis_errors_total Redis operation errors (with fallback)");
  lines.push("# TYPE dateza_redis_errors_total counter");
  for (const [op, count] of state.redisErrors) {
    lines.push(`dateza_redis_errors_total{op="${escapeLabel(op)}"} ${count}`);
  }

  return lines.join("\n") + "\n";
}

function getMetricsSnapshot() {
  const mem = process.memoryUsage();
  return {
    uptime_seconds: Number(((Date.now() - state.startedAtMs) / 1000).toFixed(2)),
    sockets_connected: state.socketsConnected,
    memory_mb: {
      rss: Number((mem.rss / 1048576).toFixed(2)),
      heap_used: Number((mem.heapUsed / 1048576).toFixed(2)),
    },
    notification_failures: state.notificationFailures,
    ai_avg_latency_ms: state.aiLatencyCount > 0 ? Number((state.aiLatencyMsSum / state.aiLatencyCount).toFixed(2)) : 0,
  };
}

function resetMetricsForTest() {
  state.httpRequests.clear();
  state.httpLatencyBuckets.clear();
  state.aiRequests.clear();
  state.mediaOps.clear();
  state.mediaBytes.clear();
  state.workerJobs.clear();
  state.backplaneEvents.clear();
  state.redisErrors.clear();
  state.notificationFailures = 0;
  state.aiLatencyMsSum = 0;
  state.aiLatencyCount = 0;
}

module.exports = {
  normalizeRoutePath,
  recordHttpRequest,
  setSocketsConnected,
  recordAiRequest,
  recordMediaOp,
  recordWorkerJob,
  recordBackplaneEvent,
  recordRedisError,
  recordNotificationFailure,
  requestContextMiddleware,
  renderPrometheus,
  getMetricsSnapshot,
  resetMetricsForTest,
};
