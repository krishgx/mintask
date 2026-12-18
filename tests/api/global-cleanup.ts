import { randomBytes } from "node:crypto"

import type { TestProject } from "vitest/node"

import { sweep, sweepStale, TEST_USER_PREFIX } from "../test-users"

export { sweepStale }

/*
 * Vitest globalSetup safety net for the API and CLI suites. Per-file
 * `cleanupUsers` covers the normal path; this covers runs that were killed,
 * timed out, or failed in a hook so rows never survive.
 *
 * Test users are never real accounts: their ids start with `test_`, which no
 * real user id (Clerk `user_...` or Better Auth ids) starts with. Every
 * statement matches on a `test_` prefix, nothing else.
 *
 * - setup: picks a run id, handed to tests through `inject("testRunId")`, so
 *   `testUserId()` makes ids like `test_<run id>_<uuid>`. Then sweeps rows
 *   left by earlier crashed runs (older than 10 minutes, so a suite running
 *   in parallel in another terminal is not disturbed).
 * - teardown: sweeps every row whose user id carries this run's id, and only
 *   those, so a parallel run's rows are never touched.
 *
 * The sweep itself lives in `tests/test-users.ts`, shared with the browser suite.
 */

export default async function setup(project: TestProject) {
  const runId = randomBytes(6).toString("hex")
  project.provide("testRunId", runId)
  if (!(await sweepStale())) return
  return async () => {
    await sweep(`${TEST_USER_PREFIX}${runId}_`)
  }
}
