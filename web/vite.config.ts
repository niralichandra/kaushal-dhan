/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const API_URL = process.env.API_URL ?? "http://localhost:4000";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    // Same-origin API in development: session cookies just work and no CORS is needed.
    proxy: { "/api": { target: API_URL, changeOrigin: false } },
  },
  preview: {
    port: 4173,
    proxy: { "/api": { target: API_URL, changeOrigin: false } },
  },
  build: {
    sourcemap: true,
    rollupOptions: {
      output: {
        // ethers is only needed for wallet linking; keep it out of the main bundle.
        manualChunks: { ethers: ["ethers"] },
      },
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
    include: ["test/**/*.test.{ts,tsx}"],
    css: false,
  },
});
