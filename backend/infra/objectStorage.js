// UPG-10: Pluggable Private Object Storage Adapter (`postgres` | `local_fs` | `s3`).
//
// Security & privacy invariants:
//  - Default driver is `postgres` (100% backward compatible with existing BYTEA rows).
//  - Object keys contain ONLY namespace + UUID (NEVER attachment keys, member emails, or plaintext filenames).
//  - S3 adapter signs requests using AWS Signature Version 4 (works with AWS S3, Cloudflare R2, MinIO, B2).
//  - Short-lived presigned GET URLs are strictly time-bounded (default 60s, max 300s) and NEVER carry E2EE keys.
//  - Staged migration supports transparent read fallback (`storage_driver` -> legacy `row.data` BYTEA).

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const metrics = require("./metrics");

const VALID_DRIVERS = new Set(["postgres", "local_fs", "s3", "cloudinary"]);
const SAFE_KEY_RE = /^[a-z0-9/_-]{6,200}$/i;

function getStorageConfig(env = process.env) {
  const rawDriver = String(env.OBJECT_STORAGE_DRIVER || "postgres").trim().toLowerCase();
  const driver = VALID_DRIVERS.has(rawDriver) ? rawDriver : "postgres";
  return {
    driver,
    localDir: env.OBJECT_STORAGE_LOCAL_DIR || "",
    s3Endpoint: (env.S3_ENDPOINT || "").replace(/\/$/, ""),
    s3Bucket: env.S3_BUCKET || "",
    s3Region: env.S3_REGION || "auto",
    s3AccessKeyId: env.S3_ACCESS_KEY_ID || "",
    s3SecretAccessKey: env.S3_SECRET_ACCESS_KEY || "",
    signedUrlTtlSeconds: Math.max(15, Math.min(300, parseInt(env.OBJECT_STORAGE_SIGNED_URL_TTL, 10) || 60)),
  };
}

function buildObjectKey(namespace, id) {
  const ns = String(namespace || "media").replace(/[^a-z0-9_-]/gi, "");
  const safeId = String(id || "").replace(/[^a-z0-9-]/gi, "");
  if (!ns || !safeId) throw new Error("Invalid object storage namespace or id");
  return `dateza/${ns}/${safeId}`;
}

function sha256Hex(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

// ---- AWS Signature Version 4 (for S3 / R2 / MinIO / B2) ------------------------------

function hmac(key, data) {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function getSigV4SigningKey(secretKey, dateStamp, region, service = "s3") {
  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, "aws4_request");
}

function encodeS3Path(bucket, key) {
  const parts = [bucket, ...key.split("/")].map((seg) => encodeURIComponent(seg));
  return "/" + parts.join("/");
}

function signS3Request({ method, endpoint, bucket, region, accessKeyId, secretAccessKey, key, payloadHash = "UNSIGNED-PAYLOAD", contentType = null, now = new Date() }) {
  const u = new URL(endpoint);
  const canonicalUri = encodeS3Path(bucket, key);
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;

  const headers = {
    host: u.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (contentType) headers["content-type"] = contentType;

  const sortedKeys = Object.keys(headers).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k].trim()}\n`).join("");
  const signedHeaders = sortedKeys.join(";");
  const canonicalRequest = [method, canonicalUri, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    crypto.createHash("sha256").update(canonicalRequest, "utf8").digest("hex"),
  ].join("\n");

  const signingKey = getSigV4SigningKey(secretAccessKey, dateStamp, region, "s3");
  const signature = crypto.createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");

  return {
    url: `${u.origin}${canonicalUri}`,
    headers: {
      ...headers,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

/**
 * Creates a short-lived SigV4 presigned GET URL for private S3 objects.
 * Never includes attachment encryption keys or sensitive user attributes.
 */
function createPresignedGetUrl(key, { env = process.env, ttlSeconds, now = new Date() } = {}) {
  const cfg = getStorageConfig(env);
  if (cfg.driver !== "s3" || !cfg.s3Endpoint || !cfg.s3Bucket || !cfg.s3AccessKeyId || !cfg.s3SecretAccessKey) {
    return null;
  }
  if (!SAFE_KEY_RE.test(key)) throw new Error("Invalid object key");
  const expires = Math.max(15, Math.min(300, Number(ttlSeconds) || cfg.signedUrlTtlSeconds));
  const u = new URL(cfg.s3Endpoint);
  const canonicalUri = encodeS3Path(cfg.s3Bucket, key);
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${cfg.s3Region}/s3/aws4_request`;

  const queryParams = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${cfg.s3AccessKeyId}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expires)],
    ["X-Amz-SignedHeaders", "host"],
  ];
  const canonicalQuery = queryParams
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");

  const canonicalRequest = ["GET", canonicalUri, canonicalQuery, `host:${u.host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    crypto.createHash("sha256").update(canonicalRequest, "utf8").digest("hex"),
  ].join("\n");
  const signingKey = getSigV4SigningKey(cfg.s3SecretAccessKey, dateStamp, cfg.s3Region, "s3");
  const signature = crypto.createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");

  return {
    url: `${u.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`,
    expires_in_seconds: expires,
    expires_at: new Date(now.getTime() + expires * 1000).toISOString(),
  };
}

// ---- Storage Operations --------------------------------------------------------------

function resolveLocalPath(localDir, key) {
  if (!localDir) throw new Error("OBJECT_STORAGE_LOCAL_DIR is not configured");
  if (!SAFE_KEY_RE.test(key)) throw new Error("Invalid object key");
  const root = path.resolve(localDir);
  const full = path.resolve(root, key);
  if (!full.startsWith(root + path.sep)) throw new Error("Path traversal rejected");
  return full;
}

function cloudinaryClient(env) {
  if (!env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET) {
    throw new Error("Cloudinary credentials are incomplete");
  }
  const client = require("cloudinary").v2;
  client.config({ cloud_name: env.CLOUDINARY_CLOUD_NAME, api_key: env.CLOUDINARY_API_KEY,
    api_secret: env.CLOUDINARY_API_SECRET, secure: true });
  return client;
}

async function putObject(key, buffer, { contentType = "application/octet-stream", env = process.env } = {}) {
  const cfg = getStorageConfig(env);
  const sha = sha256Hex(buffer);

  if (cfg.driver === "cloudinary") {
    // Ciphertext and non-image attachments remain in PostgreSQL: Cloudinary image
    // processing must never receive encrypted chat payloads or voice/video data.
    if (!/^image\/(jpeg|png|webp|gif)$/.test(contentType)) {
      return { driver: "postgres", key: null, sha256: sha, inlineBytes: buffer };
    }
    if (!SAFE_KEY_RE.test(key)) throw new Error("Invalid object key");
    const client = cloudinaryClient(env);
    await new Promise((resolve, reject) => {
      const stream = client.uploader.upload_stream(
        { public_id: key, type: "authenticated", resource_type: "image", overwrite: false },
        (err, result) => err ? reject(err) : resolve(result)
      );
      stream.on("error", reject);
      stream.end(buffer);
    });
    return { driver: "cloudinary", key, sha256: sha, inlineBytes: Buffer.alloc(0) };
  }

  if (cfg.driver === "postgres") {
    metrics.recordMediaOp("postgres", "put", "ok", buffer.length);
    return { driver: "postgres", key: null, sha256: sha, inlineBytes: buffer };
  }

  if (cfg.driver === "local_fs") {
    const dest = resolveLocalPath(cfg.localDir, key);
    await fs.promises.mkdir(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.${crypto.randomUUID().slice(0, 8)}.tmp`;
    await fs.promises.writeFile(tmp, buffer);
    await fs.promises.rename(tmp, dest);
    metrics.recordMediaOp("local_fs", "put", "ok", buffer.length);
    return { driver: "local_fs", key, sha256: sha, inlineBytes: Buffer.alloc(0) };
  }

  if (cfg.driver === "s3") {
    if (!cfg.s3Endpoint || !cfg.s3Bucket || !cfg.s3AccessKeyId || !cfg.s3SecretAccessKey) {
      metrics.recordMediaOp("s3", "put", "error");
      throw new Error("S3 object storage is selected but S3_ENDPOINT/S3_BUCKET/credentials are incomplete");
    }
    const signed = signS3Request({
      method: "PUT",
      endpoint: cfg.s3Endpoint,
      bucket: cfg.s3Bucket,
      region: cfg.s3Region,
      accessKeyId: cfg.s3AccessKeyId,
      secretAccessKey: cfg.s3SecretAccessKey,
      key,
      payloadHash: sha,
      contentType,
    });
    const res = await fetch(signed.url, { method: "PUT", headers: signed.headers, body: buffer });
    if (!res.ok) {
      metrics.recordMediaOp("s3", "put", "error");
      throw new Error(`S3 PUT failed with HTTP ${res.status}`);
    }
    metrics.recordMediaOp("s3", "put", "ok", buffer.length);
    return { driver: "s3", key, sha256: sha, inlineBytes: Buffer.alloc(0) };
  }

  throw new Error(`Unsupported storage driver: ${cfg.driver}`);
}

async function getObject(driver, key, { env = process.env } = {}) {
  const cfg = getStorageConfig(env);
  if (driver === "cloudinary") {
    if (!SAFE_KEY_RE.test(key)) throw new Error("Invalid object key");
    const client = cloudinaryClient(env);
    // The signed URL is used only server-side after the app's authorization checks.
    const url = client.url(key, { type: "authenticated", sign_url: true, secure: true });
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Cloudinary read failed with HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  }
  if (driver === "local_fs") {
    const full = resolveLocalPath(cfg.localDir, key);
    const buf = await fs.promises.readFile(full);
    metrics.recordMediaOp("local_fs", "get", "ok", buf.length);
    return buf;
  }
  if (driver === "s3") {
    if (!cfg.s3Endpoint || !cfg.s3Bucket || !cfg.s3AccessKeyId || !cfg.s3SecretAccessKey) {
      metrics.recordMediaOp("s3", "get", "error");
      throw new Error("S3 storage is not configured");
    }
    const signed = signS3Request({
      method: "GET",
      endpoint: cfg.s3Endpoint,
      bucket: cfg.s3Bucket,
      region: cfg.s3Region,
      accessKeyId: cfg.s3AccessKeyId,
      secretAccessKey: cfg.s3SecretAccessKey,
      key,
    });
    const res = await fetch(signed.url, { method: "GET", headers: signed.headers });
    if (!res.ok) {
      metrics.recordMediaOp("s3", "get", "error");
      throw new Error(`S3 GET failed with HTTP ${res.status}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    metrics.recordMediaOp("s3", "get", "ok", buf.length);
    return buf;
  }
  throw new Error(`Cannot fetch object from driver '${driver}'`);
}

async function deleteObject(driver, key, { env = process.env } = {}) {
  if (!key || driver === "postgres") return;
  const cfg = getStorageConfig(env);
  if (driver === "cloudinary") {
    if (!SAFE_KEY_RE.test(key)) throw new Error("Invalid object key");
    await cloudinaryClient(env).uploader.destroy(key, { type: "authenticated", resource_type: "image" });
    return;
  }
  if (driver === "local_fs") {
    try {
      const full = resolveLocalPath(cfg.localDir, key);
      await fs.promises.unlink(full);
      metrics.recordMediaOp("local_fs", "delete", "ok");
    } catch (err) {
      if (err?.code !== "ENOENT") metrics.recordMediaOp("local_fs", "delete", "error");
    }
    return;
  }
  if (driver === "s3" && cfg.s3Endpoint && cfg.s3Bucket && cfg.s3AccessKeyId && cfg.s3SecretAccessKey) {
    const signed = signS3Request({
      method: "DELETE",
      endpoint: cfg.s3Endpoint,
      bucket: cfg.s3Bucket,
      region: cfg.s3Region,
      accessKeyId: cfg.s3AccessKeyId,
      secretAccessKey: cfg.s3SecretAccessKey,
      key,
    });
    const res = await fetch(signed.url, { method: "DELETE", headers: signed.headers });
    metrics.recordMediaOp("s3", "delete", res.ok || res.status === 404 ? "ok" : "error");
  }
}

/**
 * Staged-migration-aware read helper:
 *  - If stored externally (`storage_driver` is `local_fs` or `s3`), reads from external storage.
 *  - If external storage suffers an outage AND legacy `row.data` BYTEA still exists, transparently
 *    falls back to legacy `row.data` (zero downtime during migration or storage incidents).
 *  - Verifies SHA-256 when `storage_sha256` is present.
 */
async function readMediaBytes(row, { env = process.env } = {}) {
  if (!row) return null;
  const driver = row.storage_driver || "postgres";
  const hasLegacyBytes = Buffer.isBuffer(row.data) && row.data.length > 0;

  if (driver !== "postgres" && row.storage_key) {
    try {
      const buf = await getObject(driver, row.storage_key, { env });
      if (row.storage_sha256 && sha256Hex(buf) !== row.storage_sha256) {
        metrics.recordMediaOp(driver, "get", "checksum_mismatch");
        throw new Error("Stored object checksum mismatch");
      }
      return buf;
    } catch (err) {
      if (hasLegacyBytes) {
        metrics.recordMediaOp("postgres", "get_fallback", "ok", row.data.length);
        return row.data;
      }
      metrics.recordMediaOp(driver, "get", "outage");
      throw err;
    }
  }

  if (hasLegacyBytes) {
    metrics.recordMediaOp("postgres", "get", "ok", row.data.length);
    return row.data;
  }
  return null;
}

async function checkStorageHealth(env = process.env) {
  const cfg = getStorageConfig(env);
  if (cfg.driver === "postgres") return { driver: "postgres", status: "ok" };
  if (cfg.driver === "local_fs") {
    try {
      if (!cfg.localDir) return { driver: "local_fs", status: "degraded", error: "missing_local_dir" };
      await fs.promises.mkdir(cfg.localDir, { recursive: true });
      await fs.promises.access(cfg.localDir, fs.constants.R_OK | fs.constants.W_OK);
      return { driver: "local_fs", status: "ok" };
    } catch {
      return { driver: "local_fs", status: "degraded" };
    }
  }
  if (cfg.driver === "s3") {
    const configured = Boolean(cfg.s3Endpoint && cfg.s3Bucket && cfg.s3AccessKeyId && cfg.s3SecretAccessKey);
    return { driver: "s3", status: configured ? "configured" : "degraded" };
  }
  if (cfg.driver === "cloudinary") {
    const configured = Boolean(env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET);
    return { driver: "cloudinary", status: configured ? "configured" : "degraded" };
  }
  return { driver: cfg.driver, status: "degraded" };
}

module.exports = {
  getStorageConfig,
  buildObjectKey,
  sha256Hex,
  signS3Request,
  createPresignedGetUrl,
  putObject,
  getObject,
  deleteObject,
  readMediaBytes,
  checkStorageHealth,
};
