import { defineConfig, devices } from "@playwright/test"

/*
 * Browser tests against the local dev server (port 3002, or E2E_PORT). Each
 * test signs in as its own throwaway `test_` user and deletes everything it
 * owns afterwards (see tests/e2e/fixtures.ts). Run with `npm run test:e2e`,
 * which loads .env.development.local; it reuses a running dev server on that
 * port or starts one.
 */
const port = Number(process.env.E2E_PORT ?? 3002)
process.env.E2E_BASE_URL = `http://localhost:${port}`

// One results folder per run, so runs going on in parallel in this checkout
// never overwrite each other's traces. Workers inherit the variable, so they
// agree with the runner on the folder; global setup removes finished runs' folders.
process.env.E2E_RUN_ID ??= String(process.pid)

const desktop = { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } }

export default defineConfig({
  testDir: "./tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  fullyParallel: true,
  workers: 3,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  // On GitHub, failures also show on the pull request's changed lines.
  reporter: process.env.CI ? [["line"], ["github"]] : [["line"]],
  outputDir: `./test-results/run-${process.env.E2E_RUN_ID}`,
  use: {
    baseURL: process.env.E2E_BASE_URL,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "desktop", use: desktop },
    { name: "phone", use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } } },
    // Dark mode reruns only the smoke tests (tagged `@smoke`).
    { name: "dark", grep: /@smoke/, use: { ...desktop, colorScheme: "dark" } },
  ],
  webServer: {
    command: `npx next dev -p ${port}`,
    // A mintask page, so another app on the same port never counts as ready.
    url: `${process.env.E2E_BASE_URL}/projects`,
    reuseExistingServer: true,
    timeout: 120_000,
  },
})
