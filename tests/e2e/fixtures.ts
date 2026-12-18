import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto"

import { neon, neonConfig } from "@neondatabase/serverless"
import { test as base, expect, type APIRequestContext, type BrowserContext } from "@playwright/test"
import { hashPassword } from "better-auth/crypto"
import { retryingFetch } from "../../src/db/retrying-fetch"
import { sweep, TEST_USER_PREFIX } from "../test-users"

// Same network-blip retry as the app's shared client (src/db/index.ts).
neonConfig.fetchFunction = retryingFetch

/*
 * Every browser test runs as its own throwaway user, never a real account:
 * - before the test opens any page, a fresh `test_<run id>_<uuid>` user with
 *   a verified email and a password is created and the browser context signs
 *   in through the app's email sign-in, so it holds a real session cookie;
 * - the `api` request context acts as that user through its own API key, so
 *   projects and tickets seeded through the public API belong to it;
 * - after the test (pages closed, projects deleted), everything the user
 *   owns is deleted and then the user, with its sessions and accounts.
 * Rows left by a killed run are swept by `global-setup.ts`.
 * Every test also fails if any page logged a console error or threw.
 */

export const E2E_PREFIX = "[e2e]"

export type TicketStatus = "backlog" | "todo" | "in_progress" | "in_review" | "done"

export type SeedTicket = {
  ref: string
  title: string
  kind?: "task" | "bug" | "milestone" | "brief"
  status?: TicketStatus
  priority?: "low" | "medium" | "high"
  /** YYYY-MM-DD. */
  due_date?: string
  body?: string
  milestone?: string
  parent?: string
  sort_order?: number
  blocked_by?: string[]
  /**
   * AI models recorded on the ticket, in order (the last is its current
   * model), as if each wrote it through the API's `X-Mintask-Model` header.
   */
  models?: string[]
}

export type TestProject = { key: string; name: string }

export type TestUser = {
  /** `test_<run id>_<uuid>`. */
  id: string
  /** `E2E <first 8 characters of the uuid>`, shown in the app's user menu. */
  name: string
  /** `<id>@example.test`. */
  email: string
  password: string
}

type TestFixtures = {
  /** This test's own signed-in user; deleted with everything it owns after the test. */
  testUser: TestUser
  /** Calls the public API (`/api/v1`) as the test user, through its own API key. */
  api: APIRequestContext
  /** Creates a fresh project (optionally with tickets) that is deleted after the test. */
  makeProject: (tickets?: SeedTicket[]) => Promise<TestProject>
  /** Changes a seeded ticket's status through the API, as `mt move` does. */
  moveTicket: (project: TestProject, ref: string, status: TicketStatus) => Promise<void>
  /**
   * Starts a browser login as `mt login` does, for a machine named with the
   * E2E_PREFIX marker. The login and any key issued for it are deleted after.
   */
  startLogin: (options?: { replacesKey?: string }) => Promise<StartedLogin>
  /** Auto: fails the test if any page logged a console error or threw. */
  failOnConsoleErrors: void
}

export type StartedLogin = {
  device_secret: string
  /** `ABCD-EFGH`. */
  login_code: string
  machineName: string
}

export function sql() {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error("DATABASE_URL is not set; run through `npm run test:e2e`.")
  return neon(url)
}

function randomKey() {
  return Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join("")
}

/** The API path of a ticket addressed by ref (`KEY:ref`). */
function ticketPath(projectKey: string, ref: string) {
  return `/api/v1/tickets/${encodeURIComponent(`${projectKey}:${ref}`)}`
}

function baseUrl() {
  const url = process.env.E2E_BASE_URL
  if (!url) throw new Error("E2E_BASE_URL is not set; run through `npm run test:e2e`.")
  return url
}

/**
 * Signs a browser context in as the user through the app's email sign-in, so
 * the session cookie lands in the context. The `context` fixture does this
 * for every test; call it for a context a test makes itself.
 */
export async function signIn(context: BrowserContext, user: TestUser) {
  const origin = baseUrl()
  const res = await context.request.post(`${origin}/api/auth/sign-in/email`, {
    data: { email: user.email, password: user.password },
    // A browser sends its origin with this POST; Better Auth checks it.
    headers: { origin },
  })
  if (!res.ok()) throw new Error(`sign in ${user.id}: ${res.status()} ${await res.text()}`)
  const cookies = await context.cookies(origin)
  if (!cookies.some((cookie) => cookie.name === "better-auth.session_token")) {
    throw new Error(`sign in ${user.id}: no better-auth.session_token cookie in the browser context`)
  }
}

// One password per worker process: hashing is slow on purpose, and every
// test user is deleted after its test anyway.
const testPassword = randomBytes(18).toString("base64url")
let testPasswordHash: Promise<string> | undefined

export const test = base.extend<TestFixtures>({
  // The fixture callbacks are named `provide`, not `use`, so the React hooks lint rule leaves them alone.
  testUser: async ({}, provide) => {
    const runId = process.env.E2E_RUN_ID
    if (!runId) throw new Error("E2E_RUN_ID is not set; run through `npm run test:e2e`.")
    const uuid = randomUUID()
    const id = `${TEST_USER_PREFIX}${runId}_${uuid}`
    const user: TestUser = {
      id,
      name: `E2E ${uuid.slice(0, 8)}`,
      email: `${id}@example.test`,
      password: testPassword,
    }
    // Better Auth's own hashing, so its email sign-in accepts the password.
    testPasswordHash ??= hashPassword(testPassword)
    const hash = await testPasswordHash
    const db = sql()
    try {
      await db.transaction([
        db`insert into auth_users (id, name, email, email_verified)
           values (${id}, ${user.name}, ${user.email}, true)`,
        // Better Auth's email-and-password account: provider "credential",
        // whose account id is the user id.
        db`insert into auth_accounts (id, account_id, provider_id, user_id, password)
           values (${randomUUID()}, ${id}, 'credential', ${id}, ${hash})`,
      ])
      await provide(user)
    } finally {
      await sweep(id)
    }
  },

  // Signs the browser context in as the test user before any page opens,
  // through the app's normal email sign-in, so the session cookie lands in
  // the context.
  context: async ({ context, testUser }, provide) => {
    await signIn(context, testUser)
    await provide(context)
  },

  api: async ({ playwright, testUser }, provide) => {
    const key = `mt_${randomBytes(32).toString("base64url")}`
    await sql()`
      insert into api_keys (user_id, name, prefix, hash)
      values (${testUser.id}, 'e2e test', ${key.slice(0, 8)},
              ${createHash("sha256").update(key).digest("hex")})`
    const api = await playwright.request.newContext({
      baseURL: baseUrl(),
      extraHTTPHeaders: { authorization: `Bearer ${key}` },
    })
    try {
      await provide(api)
    } finally {
      // The key goes with the test user.
      await api.dispose()
    }
  },

  failOnConsoleErrors: [
    async ({ context }, provide) => {
      const errors: string[] = []
      context.on("console", (message) => {
        if (message.type() !== "error") return
        const { url, lineNumber } = message.location()
        errors.push(`console.error: ${message.text()}${url ? ` (${url}:${lineNumber})` : ""}`)
      })
      context.on("weberror", (error) => errors.push(`page error: ${error.error().message}`))
      await provide()
      expect(errors, "console errors or uncaught page errors").toEqual([])
    },
    { auto: true },
  ],

  makeProject: async ({ api, context }, provide, testInfo) => {
    const made: string[] = []
    await provide(async (tickets = []) => {
      let key = ""
      let name = ""
      for (let attempt = 0; attempt < 5 && !key; attempt++) {
        const candidate = randomKey()
        // The key makes the name unique too, so parallel runs of one test never share a card name.
        const candidateName = `${E2E_PREFIX} ${candidate} ${testInfo.title}`.slice(0, 80)
        const res = await api.post("/api/v1/projects", { data: { key: candidate, name: candidateName } })
        if (res.ok()) [key, name] = [candidate, candidateName]
        else if (res.status() !== 409) throw new Error(`create project: ${res.status()} ${await res.text()}`)
      }
      expect(key, "a free project key").not.toBe("")
      made.push(key)
      if (tickets.length > 0) {
        // The import API takes no models; they are recorded below.
        const payload = tickets.map((ticket) => {
          const fields: Omit<SeedTicket, "models"> & { models?: string[] } = { ...ticket }
          delete fields.models
          return fields
        })
        const res = await api.post("/api/v1/tickets/import", { data: { project: key, tickets: payload } })
        expect(res.ok(), `import: ${await res.text()}`).toBe(true)
        // The API records a model per write, so each one is a no-op title write under its header.
        for (const ticket of tickets) {
          for (const model of ticket.models ?? []) {
            const write = await api.patch(ticketPath(key, ticket.ref), {
              data: { title: ticket.title },
              headers: { "x-mintask-model": model },
            })
            expect(write.ok(), `record model ${model} on ${ticket.ref}: ${await write.text()}`).toBe(true)
          }
        }
      }
      return { key, name }
    })
    // Close the pages first: an open project page keeps polling its live
    // updates and would log a 404 once its project is gone.
    for (const page of context.pages()) await page.close()
    for (const key of made) {
      await api.delete(`/api/v1/projects/${key}`, { headers: { "x-confirm-project": key } })
    }
  },

  startLogin: async ({ request, testUser }, provide) => {
    const started: StartedLogin[] = []
    await provide(async ({ replacesKey } = {}) => {
      const machineName = `${E2E_PREFIX} ${randomKey()}`
      const res = await request.post("/api/v1/cli-login", {
        data: { machine_name: machineName, ...(replacesKey ? { replaces_key: replacesKey } : {}) },
      })
      expect(res.ok(), `start login: ${await res.text()}`).toBe(true)
      const login = { ...((await res.json()) as Omit<StartedLogin, "machineName">), machineName }
      started.push(login)
      return login
    })
    const db = sql()
    for (const login of started) {
      const hash = createHash("sha256").update(login.device_secret).digest("hex")
      await db.transaction([
        db`delete from cli_logins where device_secret_hash = ${hash}`,
        db`delete from api_keys where user_id = ${testUser.id}
           and name = ${`mt on ${login.machineName}`}`,
      ])
    }
  },

  moveTicket: async ({ api }, provide) => {
    await provide(async (project, ref, status) => {
      const res = await api.patch(ticketPath(project.key, ref), { data: { status } })
      expect(res.ok(), `move ${ref} to ${status}: ${await res.text()}`).toBe(true)
    })
  },
})

export { expect }
