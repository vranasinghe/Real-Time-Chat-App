// Creating and disabling staff accounts. Used only by scripts/admin-create.js: there is no route for it.

const crypto = require("node:crypto");
const db = require("../db");
const config = require("../config");
const { hashPassword } = require("../passwords");
const { sealSecret } = require("./totp");

const ROLES = ["moderator", "admin"];
const cleanEmail = (email) => String(email ?? "").trim().toLowerCase();

/** Returns the generated password and authenticator secret. They cannot be read again later. */
async function createStaff({ email, role }) {
  const address = cleanEmail(email);
  if (!/^[^\s@]+@[^\s@]+$/.test(address)) throw new Error("Enter a valid e-mail address.");
  if (!ROLES.includes(role)) throw new Error(`The role must be one of: ${ROLES.join(", ")}.`);
  const id = crypto.randomUUID();
  const password = crypto.randomBytes(18).toString("base64url");
  const secret = crypto.randomBytes(20);
  const added = await db.query(
    `INSERT INTO admin_users (id, email, password_hash, role, totp_secret_enc) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (email) DO NOTHING`,
    [id, address, await hashPassword(password), role, sealSecret(secret, config.admin.totpKey, id)]
  );
  if (!added.rowCount) throw new Error("A staff account with this e-mail already exists.");
  return { id, email: address, role, password, secret };
}

/** Takes effect on the next request: every request checks the account (see session.js). */
async function disableStaff(email) {
  const done = await db.query("UPDATE admin_users SET disabled_at = now() WHERE email = $1 AND disabled_at IS NULL", [cleanEmail(email)]);
  if (!done.rowCount) throw new Error("No active staff account has this e-mail.");
}

module.exports = { ROLES, cleanEmail, createStaff, disableStaff };
