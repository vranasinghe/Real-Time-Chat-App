# Dateza

Dateza is a full-stack dating app for discovering profiles, matching through mutual likes, and chatting in real time. It pairs a React Native client for web, Android, and iOS with an Express and Socket.IO backend backed by PostgreSQL.

## Try the two-device live demo

[Open the configured Dateza web app](https://real-time-chat-app-mobile-nu.vercel.app/) · [Demo setup and behavior](docs/PRODUCTION_DEMO.md)

When the deployment has **Live Demo** enabled, you can try a real chat without creating an account.

1. Open **Live Demo** and choose a fictional profile.
2. Select **Create second-device link**. Open it on another device or in a separate browser tab, then select **Join demo chat**.
3. On the first device, select **Open live chat**. Send a message from each side and watch it arrive in the other session.
4. To try private photo sharing, add a sample photo under **Edit Profile**, then open the other person's profile from chat and choose **Share**.

Each demo starts with a private, pre-matched pair and a room-scoped set of fictional discovery profiles. Guest links are single-use, and the backend stores only a digest of the invite code. The host can reset the room. Rooms expire after 24 hours by default.

## Engineering highlights

| Feature | Implementation |
| --- | --- |
| **Concurrent matching** | A PostgreSQL transaction records the swipe and any resulting match. A unique constraint and `ON CONFLICT` prevent duplicate matches when mutual likes arrive together. Socket notifications go out after commit. [Swipe handler](backend/swipes.js) |
| **Persistent realtime chat** | Socket.IO delivers chat events and presence updates. Integration tests exercise message persistence and duplicate prevention using real sockets, simulated clients, and a local PostgreSQL database. [Realtime backend](backend/realtime.js) · [Integration tests](backend/test/integration.test.js) |
| **Member safety and private media** | Block and unmatch affect conversation access on the server. Private albums can be shared with individual matches and access can be revoked. [Member safety](backend/memberSafety.js) · [Private albums](backend/privatePhotos.js) |
| **Web and native sessions** | Web uses same-origin API proxying and cookie sessions. Native clients use bearer sessions with token storage backed by SecureStore. Both use the same API and database. [Auth and deployment](docs/AUTH_AND_DEPLOYMENT.md) |

## Stack and versions

- **Runtime** — Node.js **22.x**, as specified in [`.nvmrc`](.nvmrc) and the [root package manifest](package.json).
- **Client** — React Native, **Expo SDK 54** (`expo ~54.0.35`), **Expo Router 6** (`expo-router ~6.0.24`), and Zustand. See the [client manifest](mobile/package.json).
- **Backend** — Express, Socket.IO, and PostgreSQL. Schema changes are tracked in [SQL migrations](docs/implementation/DATABASE_MIGRATIONS.md).
- **Hosting configuration** — [Vercel for the Expo web client](mobile/vercel.json) and [Render for the API](render.yaml), with an external PostgreSQL database.

## Run locally

Use Node.js 22.x, Git, and a PostgreSQL database. From the repository root:

```sh
npm ci --prefix backend
npm ci --prefix mobile
```

Copy [`backend/.env.example`](backend/.env.example) to `backend/.env` and [`mobile/.env.example`](mobile/.env.example) to `mobile/.env`. Set `DATABASE_URL` and a long random `JWT_SECRET` in the backend file. The templates use port `3000` for the API. Set `DEMO_LOGIN_ENABLED=true` in the backend file to try the live demo locally.

Run these commands in separate terminals:

```sh
npm run dev:backend
npm run dev:mobile
```

Press **w** in the Expo terminal to open the web client. For a hosted setup, follow the [deployment guide](docs/AUTH_AND_DEPLOYMENT.md) and [live demo configuration](docs/PRODUCTION_DEMO.md).

## Tests and verification

```sh
npm run test:backend  # Database-free backend tests
npm run test:all      # Backend unit and integration tests, client typecheck, lint, and web export
npm run test:e2e      # Backend end-to-end checks for chat and images
```

The repository documents local web checks and automated backend coverage for sessions, chat, and image handling. Android and iOS device verification remains open. See the [test report](docs/implementation/TEST_REPORT.md) and [known limitations](docs/implementation/KNOWN_LIMITATIONS.md) for coverage and deployment constraints.

## License

See [LICENSE](LICENSE).
