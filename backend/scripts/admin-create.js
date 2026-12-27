// Creates or disables a staff account for the admin dashboard. Run it yourself, on your own computer:
//
//   node scripts/admin-create.js you@example.com admin
//   node scripts/admin-create.js someone@example.com moderator
//   node scripts/admin-create.js someone@example.com --disable
//
// It uses DATABASE_URL, ADMIN_ORIGIN and ADMIN_TOTP_KEY from backend/.env (or the environment).
// ADMIN_TOTP_KEY must be the same value the server uses, or the codes will not work there.
// The password and the authenticator key are shown once and cannot be shown again.

const readline = require("node:readline/promises");
const config = require("../config");
const db = require("../db");
const { createStaff, disableStaff } = require("../admin/staff");
const { base32, setupLink } = require("../admin/totp");

async function main() {
  const [email, action] = process.argv.slice(2);
  if (!email || !action) throw new Error("Usage: node scripts/admin-create.js <e-mail> <moderator|admin|--disable>");
  config.validate();
  if (!config.admin.enabled) throw new Error("Set ADMIN_ORIGIN and ADMIN_TOTP_KEY first (see .env.example).");

  const { hostname, pathname } = new URL(config.databaseUrl);
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question(`This changes staff accounts in ${pathname.slice(1)} on ${hostname}. Type yes to continue: `);
  prompt.close();
  if (answer.trim().toLowerCase() !== "yes") throw new Error("Nothing was changed.");

  if (action === "--disable") {
    await disableStaff(email);
    console.log("Disabled. Their open sessions stop working now.");
    return;
  }
  const staff = await createStaff({ email, role: action });
  console.log(`
Staff account created: ${staff.email} (${staff.role})

Password:           ${staff.password}
Authenticator key:  ${base32(staff.secret)}
Authenticator link: ${setupLink(staff.secret, staff.email)}

Save the password in a password manager and add the key to an authenticator app now.
Neither can be shown again.`);
}

main()
  .catch((err) => {
    console.error(err.code === "42P01" ? "The staff tables do not exist yet. Start the server once so it can create them." : err.message);
    process.exitCode = 1;
  })
  .finally(() => db.close());
