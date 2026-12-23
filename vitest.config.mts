import { fileURLToPath } from "node:url"

import { defineConfig } from "vitest/config"

// Unit and API integration tests. API tests hit the Neon dev branch from
// .env.development.local (loaded by the `test` script), never production.
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "tests/api/**/*.test.ts"],
    globalSetup: ["./tests/api/global-cleanup.ts"],
    // Only stops a hung test: the longest ones make about 20 requests in a row,
    // each several round trips to a database that may be far away.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
})
