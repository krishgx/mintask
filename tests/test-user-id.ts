import { randomUUID } from "node:crypto"

import { inject } from "vitest"

import { TEST_USER_PREFIX } from "./test-users"

export { TEST_USER_PREFIX }

declare module "vitest" {
  export interface ProvidedContext {
    /** Set by `tests/api/global-cleanup.ts`; absent in suites without it. */
    testRunId?: string
  }
}

/**
 * A fresh fake user id for a test. Inside a run with the global cleanup it is
 * `test_<run id>_<uuid>`, so the run's teardown removes only its own rows and
 * never those of another run going on at the same time.
 */
export function testUserId(): string {
  const runId = inject("testRunId")
  return runId
    ? `${TEST_USER_PREFIX}${runId}_${randomUUID()}`
    : `${TEST_USER_PREFIX}${randomUUID()}`
}
