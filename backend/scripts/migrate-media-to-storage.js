#!/usr/bin/env node
// UPG-10: Staged, Idempotent, Checksum-Verified Media Migration Tool
// Copies legacy PostgreSQL BYTEA rows into configured Object Storage (`local_fs` or `s3`),
// reads them back to verify SHA-256 byte-for-byte, and updates `storage_driver`, `storage_key`,
// `storage_sha256`, and `storage_migrated_at`.
//
// SAFETY GUARANTEE: This tool NEVER deletes legacy `data` BYTEA bytes. Legacy bytes remain as an
// instant rollback fallback until verified migration soak and explicit owner approval.
//
// Usage:
//   OBJECT_STORAGE_DRIVER=local_fs OBJECT_STORAGE_LOCAL_DIR=/tmp/media node scripts/migrate-media-to-storage.js [--dry-run] [--table=images] [--batch=50]

const db = require("../db");
const logger = require("../logger");
const storage = require("../infra/objectStorage");

const TABLES = [
  { name: "images", namespace: "images", contentTypeCol: "content_type" },
  { name: "ephemeral_media", namespace: "ephemeral", contentTypeCol: "content_type" },
  { name: "private_photos", namespace: "private-photos", contentTypeCol: "content_type" },
  { name: "encrypted_voice_notes", namespace: "voice", contentTypeCol: "content_type" },
];

async function migrateTable(tableMeta, { dryRun = false, batchSize = 50, env = process.env } = {}) {
  const cfg = storage.getStorageConfig(env);
  if (cfg.driver === "postgres") {
    throw new Error("Set OBJECT_STORAGE_DRIVER to 'local_fs', 's3', or 'cloudinary' before running migration.");
  }

  const rows = (
    await db.query(
      `SELECT id, ${tableMeta.contentTypeCol} AS content_type, data
       FROM ${tableMeta.name}
       WHERE storage_driver = 'postgres' AND octet_length(data) > 0
       ${cfg.driver === "cloudinary" ? "AND content_type IN ('image/jpeg','image/png','image/webp','image/gif')" : ""}
       ORDER BY id ASC
       LIMIT $1`,
      [batchSize]
    )
  ).rows;

  const summary = { table: tableMeta.name, scanned: rows.length, migrated: 0, verified: 0, errors: 0, dryRun };

  for (const row of rows) {
    const key = storage.buildObjectKey(tableMeta.namespace, row.id);
    const expectedSha = storage.sha256Hex(row.data);
    if (dryRun) {
      summary.migrated += 1;
      continue;
    }
    try {
      const stored = await storage.putObject(key, row.data, { contentType: row.content_type || "application/octet-stream", env });
      if (stored.driver !== cfg.driver || !stored.key) throw new Error("Storage driver did not accept this object");
      // Read-back SHA-256 verification before switching storage_driver pointer
      const readBack = await storage.getObject(cfg.driver, key, { env });
      if (storage.sha256Hex(readBack) !== expectedSha) {
        throw new Error(`Checksum mismatch on read-back for ${tableMeta.name}:${row.id}`);
      }
      summary.verified += 1;

      await db.query(
        `UPDATE ${tableMeta.name}
         SET storage_driver = $2,
             storage_key = $3,
             storage_sha256 = $4,
             storage_migrated_at = NOW()
         WHERE id = $1`,
        [row.id, cfg.driver, key, expectedSha]
      );
      summary.migrated += 1;
    } catch (err) {
      summary.errors += 1;
      logger.error("staged media migration row failed", err, { table: tableMeta.name, id: row.id });
    }
  }

  return summary;
}

async function runMigrationCli() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const tableArg = (args.find((a) => a.startsWith("--table=")) || "").split("=")[1] || null;
  const batchArg = parseInt((args.find((a) => a.startsWith("--batch=")) || "").split("=")[1], 10) || 50;

  await db.initDb();
  const targets = tableArg ? TABLES.filter((t) => t.name === tableArg) : TABLES;
  if (targets.length === 0) {
    throw new Error(`Unknown table '${tableArg}'. Choose one of: ${TABLES.map((t) => t.name).join(", ")}`);
  }

  const results = [];
  for (const t of targets) {
    results.push(await migrateTable(t, { dryRun, batchSize: batchArg }));
  }
  console.log(JSON.stringify({ ok: results.every((r) => r.errors === 0), results }, null, 2));
  await db.close();
}

if (require.main === module) {
  runMigrationCli().catch(async (err) => {
    console.error(err.message || err);
    await db.close().catch(() => {});
    process.exit(1);
  });
}

module.exports = { TABLES, migrateTable };
