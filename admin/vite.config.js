import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The dashboard and the API share one origin, as they do behind Vercel (see vercel.json).
// For local work set ADMIN_ORIGIN=http://localhost:5174 in backend/.env.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    strictPort: true,
    proxy: { "/api/admin": process.env.ADMIN_BACKEND_URL || "http://localhost:3000" },
  },
});
