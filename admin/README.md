# Dateza staff dashboard

Staff sign in here to read and close member reports. It is a separate site from the app and talks only to `/api/admin`.

## Run it locally

1. In `backend/.env` set `ADMIN_ORIGIN=http://localhost:5174` and `ADMIN_TOTP_KEY` to a long random string.
2. Start the backend once, so it creates the staff tables: `npm run dev:backend`.
3. Create your account: `cd backend`, then `node scripts/admin-create.js you@example.com admin`. It names the database it will change and asks first. Save the password and add the key to an authenticator app.
4. In `admin/`: `npm ci`, then `npm run dev`. If the backend is not on port 3000, set `ADMIN_BACKEND_URL` first.

To look around without an account, use a local database and set `ADMIN_DEMO_LOGIN=true` as well: the sign-in page then shows **Continue as demo admin** and step 3 is not needed. The server refuses to start with it in production or with a hosted database.

## Put it online

1. Create a second Vercel project from this repository with `admin` as its root directory. `vercel.json` sends `/api/admin/*` to the backend on Render.
2. On Render set `ADMIN_ORIGIN` to the new site's `https://` address and `ADMIN_TOTP_KEY` to a long random string. Save both together: the server refuses to start with only one.
3. Run `admin-create.js` with the hosted `DATABASE_URL` and the same `ADMIN_TOTP_KEY`.

To remove someone: `node scripts/admin-create.js them@example.com --disable`. They are signed out at once.
