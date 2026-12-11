import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // node:sqlite is synchronous and each test file uses its own in-memory DB.
    pool: "forks",
  },
});
