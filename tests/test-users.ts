import { neon, neonConfig } from "@neondatabase/serverless"

import { retryingFetch } from "../src/db/retrying-fetch"

// Same network-blip retry as the app's shared client (src/db/index.ts).
neonConfig.fetchFunction = retryingFetch

/*
 * Test users shared by the API, CLI and browser suites, free of vitest so
 * Playwright can load it too.
 *
 * Test users are never real accounts: their ids start with `test_`, which no
 * real user id (Clerk `user_...` or Better Auth ids) starts with. Every sweep
 * statement matches on a `test_` prefix, nothing else.
 */

/** Every test user id starts with this; real user ids never do. */
export const TEST_USER_PREFIX = "test_"

/**
 * Deletes every row of the users whose id starts with `prefix`, and those
 * users, created before `before` (default: all of them). `prefix` must start
 * with TEST_USER_PREFIX.
 */
export async function sweep(prefix: string, before?: Date) {
  if (!prefix.startsWith(TEST_USER_PREFIX)) {
    throw new Error(`refusing to sweep users outside ${TEST_USER_PREFIX}: ${prefix}`)
  }
  const url = process.env.DATABASE_URL
  if (!url) return
  const sql = neon(url)
  const cutoff = before ?? new Date(8.64e15)
  // Projects cascade to tickets and ticket_notes; workspaces cascade to
  // tasks/subtasks; auth_users cascades to auth_sessions/auth_accounts.
  // api_keys, cli_logins, ideas, the per-user limit counters and the user_id
  // text columns have no FK, so they are explicit. Pending cli_logins and
  // per-IP counters have no user; the start endpoint deletes them once expired.
  await sql.transaction([
    sql`delete from cli_logins where starts_with(user_id, ${prefix}) and created_at < ${cutoff}`,
    sql`delete from limit_counters where starts_with(key, ${`code-miss:${prefix}`}) and window_start < ${cutoff}`,
    sql`delete from api_keys where starts_with(user_id, ${prefix}) and created_at < ${cutoff}`,
    sql`delete from tickets where starts_with(user_id, ${prefix}) and created_at < ${cutoff}`,
    sql`delete from projects where starts_with(user_id, ${prefix}) and created_at < ${cutoff}`,
    sql`delete from workspaces where starts_with(user_id, ${prefix}) and created_at < ${cutoff}`,
    sql`delete from ideas where starts_with(user_id, ${prefix}) and created_at < ${cutoff}`,
    sql`delete from auth_users where starts_with(id, ${prefix}) and created_at < ${cutoff}`,
  ])
}

/**
 * Removes test rows older than 10 minutes (left by crashed runs), so a run
 * going on in parallel in another terminal is not disturbed. Returns false
 * when there is no database to sweep.
 */
export async function sweepStale() {
  const url = process.env.DATABASE_URL
  if (!url) return false
  // Use the database clock so local clock skew cannot matter.
  const [row] = await neon(url)`select now() as now`
  const now = new Date(row.now as string)
  await sweep(TEST_USER_PREFIX, new Date(now.getTime() - 10 * 60_000))
  return true
}
