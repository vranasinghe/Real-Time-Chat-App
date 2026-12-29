const { Pool, types } = require("pg");
const fs = require("fs");
const path = require("path");
const config = require("./config");
const logger = require("./logger");

// DATE columns (birthdate) are returned as "YYYY-MM-DD" strings. The driver's default turns them into a
// Date at LOCAL midnight, which shifts the calendar day when serialised, a real problem for an age check.
types.setTypeParser(1082, (value) => value);

const connectionString = config.databaseUrl;

// SSL: Neon and most hosted Postgres put `sslmode=require` in the URL, which pg honours.
// Certificate verification stays strict unless DATABASE_SSL_ALLOW_SELF_SIGNED=true is explicitly set.
const customCa = process.env.DATABASE_CA_CERT ? process.env.DATABASE_CA_CERT.replace(/\\n/g, "\n") : undefined;
const sslConfig = customCa
  ? { rejectUnauthorized: true, ca: customCa }
  : process.env.DATABASE_SSL_ALLOW_SELF_SIGNED === "true"
  ? { rejectUnauthorized: false }
  : undefined;

const PG_POOL_MAX = parseInt(process.env.PG_POOL_MAX, 10) || 10;
const pool = new Pool({
  connectionString: connectionString,
  ssl: sslConfig,
  max: PG_POOL_MAX,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

function getPoolStats() {
  return {
    total: pool.totalCount,
    idle: pool.idleCount,
    waiting: pool.waitingCount,
    max: PG_POOL_MAX,
  };
}

pool.on("error", (err) => {
  logger.error("unexpected error on idle database client", err);
});

const dbSafety = require("./dbSafety");

const MIGRATIONS_DIR = path.join(__dirname, "migrations");

// Runs fn(query) in one transaction on `targetPool`: commits if it resolves, rolls back if it throws.
async function transactionOn(targetPool, fn) {
  const client = await targetPool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn((text, params) => client.query(text, params));
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* connection already broken */
    }
    throw err;
  } finally {
    client.release();
  }
}

const withTransaction = (fn) => transactionOn(pool, fn);

// Runs the SQL files in migrations/ that have not been applied yet, in name order, each in
// its own transaction, and records them in schema_migrations. Never edit an applied file:
// add a new one. A file that fails rolls back completely and is NOT recorded.
//
// Destructive files (DELETE FROM / DROP / TRUNCATE ...) are refused on any database that is
// not local, unless reviewed and explicitly allowed (see dbSafety.js). The check runs for ALL
// pending files before the first one is applied, so a refusal never leaves a half-applied set.
//
// Options exist so tests can run against a scratch database and directory.
const runMigrations = async ({
  dir = MIGRATIONS_DIR,
  targetPool = pool,
  databaseUrl = connectionString,
  env = process.env,
} = {}) => {
  await targetPool.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name TEXT PRIMARY KEY,
       applied_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
     )`
  );
  if (!fs.existsSync(dir)) return [];
  const files = dbSafety.orderMigrationFiles(fs.readdirSync(dir));
  const applied = new Set((await targetPool.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
  for (const name of applied) {
    if (!files.includes(name) && !dbSafety.RETIRED_MIGRATION_NAMES.has(name)) {
      logger.warn("migration recorded in the database but missing on disk", { file: name });
    }
  }

  const pending = files.filter((f) => !applied.has(f)).map((file) => ({ file, sql: fs.readFileSync(path.join(dir, file), "utf8") }));
  for (const { file, sql } of pending) {
    const decision = dbSafety.assertMigrationAllowed({ file, sql, databaseUrl, env });
    if (decision.destructive) logger.warn("applying destructive migration", { file, reasons: decision.reasons, why: decision.why });
  }

  const done = [];
  for (const { file, sql } of pending) {
    await transactionOn(targetPool, async (q) => {
      await q(sql);
      await q("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
    });
    logger.info("migration applied", { file });
    done.push(file);
  }
  return done;
};

// Creates / upgrades tables. Throws on failure so the server never starts half-working
// (callers retry, then exit).
const initDb = async () => {
  {
    const sqlPath = path.join(__dirname, "db_init.sql");
    const sql = fs.readFileSync(sqlPath, "utf8");
    await pool.query(sql);
    await runMigrations();
    logger.info("database tables verified/created");
    if (config.isProduction) {
      logger.info("production environment: skipping mock profile seeding");
    } else if (!dbSafety.canSeedDevData({ databaseUrl: connectionString })) {
      // A developer machine pointed at a hosted database must not fill it with fake accounts
      // (some of which have a known password). Set ALLOW_REMOTE_DEV_SEED=true to override.
      logger.warn("skipping mock and showcase profile seeding: the database is not local");
    } else {
      await require("./showcaseProfiles").seedShowcaseProfiles((text, params) => pool.query(text, params));
      await markFixturesComplete();
      await seedIvyPrivatePhoto();
    }
  }
};

// Only local fictional accounts receive this fixture; it is never automatically shared.
async function seedIvyPrivatePhoto() {
  const photo = fs.readFileSync(path.join(__dirname, "private-fixtures", "ivy-beach.png"));
  const storage = require("./infra/objectStorage");
  const sha = storage.sha256Hex(photo);
  const owners = await pool.query(
    `SELECT p.id FROM profiles p
     WHERE ((p.id = 'seed-showcase-ivy' AND p.is_demo = false)
        OR (p.is_demo = true AND p.demo_room_id IS NOT NULL AND
            p.id IN ('demo-' || p.demo_room_id::text || '-showcase-ivy',
                     'demo-' || p.demo_room_id::text || '-ivy')))
       AND NOT EXISTS (SELECT 1 FROM private_photos photo
                       WHERE photo.owner_id = p.id AND photo.deleted_at IS NULL
                         AND (photo.data = $1 OR photo.storage_sha256 = $2))`,
    [photo, sha]
  );
  for (const owner of owners.rows) {
    const id = require("node:crypto").randomUUID();
    const stored = await storage.putObject(storage.buildObjectKey("private-photos", id), photo, { contentType: "image/png" });
    await pool.query(
      `INSERT INTO private_photos (id, owner_id, content_type, data, bytes, storage_driver, storage_key, storage_sha256)
       VALUES ($1, $2, 'image/png', $3, $4, $5, $6, $7)`,
      [id, owner.id, stored.inlineBytes, photo.length, stored.driver, stored.key, stored.sha256]
    );
  }
}

// Development fixtures (mock and showcase profiles) stand in for finished, verified members so that
// discovery, which only lists eligible members, still shows them on a local database. Only ever runs on a
// local database (see canSeedDevData above); touches nothing but these two columns of fixture rows.
const markFixturesComplete = async () => {
  await pool.query(
    `UPDATE profiles
     SET email_verified_at = COALESCE(email_verified_at, NOW()),
         profile_completed_at = COALESCE(profile_completed_at, NOW())
     WHERE id LIKE 'seed-%'`
  );
};


module.exports = {
  query: (text, params) => pool.query(text, params),
  pool,
  getPoolStats,
  initDb,
  runMigrations,
  withTransaction,
  close: () => pool.end(),
  ping: () => pool.query("SELECT 1"),
};
