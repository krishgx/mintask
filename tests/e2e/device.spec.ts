import { createHash, randomBytes } from "node:crypto"

import type { Page } from "@playwright/test"
import { E2E_PREFIX, expect, sql, test } from "./fixtures"

/*
 * The /device approval page for `mt login` (CLI login spec, piece P2, and
 * "Changes after review": the code is always typed, never read from a link).
 * Logins are seeded through the public start endpoint; the database is only
 * touched to set up expiry, the wrong-code limit and the key cap.
 *
 * Each test signs in as its own throwaway user, so per-user limits never
 * collide and these tests run in parallel across desktop and phone.
 */

const SHOTS = process.env.DEVICE_SHOTS_DIR

/** Screenshots at 1280 and 390, light and dark, when DEVICE_SHOTS_DIR is set. */
async function shoot(page: Page, name: string) {
  if (!SHOTS) return
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.screenshot({ path: `${SHOTS}/device-${name}-${width}-${scheme}.png`, fullPage: true })
    }
  }
  await page.emulateMedia({ colorScheme: "light" })
  await page.setViewportSize({ width: 1440, height: 900 })
}

function poll(page: Page, deviceSecret: string) {
  return page.request.post("/api/v1/cli-login/token", { data: { device_secret: deviceSecret } })
}

/** Types `code` into the code form already on the page and continues. */
async function typeCode(page: Page, code: string) {
  await page.getByLabel("Login code").fill(code)
  await page.getByRole("button", { name: "Continue" }).click()
}

/** Opens /device and types `code`, as a person does from their terminal. */
async function openWithCode(page: Page, code: string) {
  await page.goto("/device")
  await expect(page.getByRole("heading", { name: "Sign in to mt" })).toBeVisible()
  await typeCode(page, code)
}

test("signed out: /device asks to sign in first, then comes back to the code form", async ({
  page,
  context,
  testUser,
}) => {
  test.skip(Boolean(process.env.DEV_AUTH_USER_ID?.trim()), "DEV_AUTH_USER_ID skips sign-in on this server; CI runs this")
  await context.clearCookies()
  await page.goto("/device")
  await expect(page).toHaveURL("/sign-in?redirect=%2Fdevice")
  await page.getByLabel("Email").fill(testUser.email)
  await page.getByLabel("Password", { exact: true }).fill(testUser.password)
  await page.getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(page).toHaveURL("/device")
  await expect(page.getByRole("heading", { name: "Sign in to mt" })).toBeVisible()
})

test("no site can frame the approval page (clickjacking)", async ({ request }) => {
  const res = await request.get("/device")
  expect(res.headers()["content-security-policy"]).toContain("frame-ancestors 'none'")
  expect(res.headers()["x-frame-options"]).toBe("DENY")
})

test("enter code: the page asks for the code and continues to it", async ({ page, startLogin }) => {
  const login = await startLogin()
  await page.goto("/device")
  await expect(page.getByRole("heading", { name: "Sign in to mt" })).toBeVisible()
  await expect(page.getByText("Type the code shown in your terminal.")).toBeVisible()
  const input = page.getByLabel("Login code")
  await expect(input).toBeFocused()
  await shoot(page, "enter")

  // Too short: caught on the page, no lookup.
  await typeCode(page, "abc")
  await expect(page.getByText("Enter the 8-character code from your terminal.")).toBeVisible()

  // Lowercase without the dash still works; the URL never holds the code.
  await typeCode(page, login.login_code.replace("-", "").toLowerCase())
  await expect(page.getByRole("heading", { name: "Approve this login?" })).toBeVisible()
  await expect(page).toHaveURL("/device")
})

test("an old ?code= link shows the empty code form and reveals nothing", async ({ page, startLogin }) => {
  const login = await startLogin()
  await page.goto(`/device?code=${login.login_code}`)
  await expect(page.getByRole("heading", { name: "Sign in to mt" })).toBeVisible()
  await expect(page.getByLabel("Login code")).toHaveValue("")
  await expect(page.getByRole("heading", { name: "Approve this login?" })).toHaveCount(0)
  await expect(page.getByText(login.login_code)).toHaveCount(0)
  await expect(page.getByText(login.machineName)).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0)

  // The login itself is untouched: it is still pending.
  const res = await poll(page, login.device_secret)
  expect(((await res.json()) as { error: { code: string } }).error.code).toBe("authorization_pending")
})

test("enter code: letters that cannot be in a code show the form error", async ({ page }) => {
  await openWithCode(page, "IIII-OOOO")
  await expect(page.getByRole("heading", { name: "Sign in to mt" })).toBeVisible()
  await expect(page.getByText("Enter the 8-character code from your terminal.")).toBeVisible()
  await expect(page.getByLabel("Login code")).toBeFocused()
})

test("confirm and approve: the key is issued to mt and shows in the API keys dialog", async ({ page, startLogin }) => {
  const login = await startLogin()
  await openWithCode(page, login.login_code)

  await expect(page.getByRole("heading", { name: "Approve this login?" })).toBeVisible()
  await expect(page.getByText(login.login_code, { exact: true })).toBeVisible()
  await expect(page.getByText("Does this match the code in your terminal?")).toBeVisible()
  await expect(page.getByText(`A computer calling itself ${login.machineName} wants to sign in to mt`)).toBeVisible()
  await expect(page.getByText("Started less than a minute ago.")).toBeVisible()
  await expect(
    page.getByText(
      "Only approve if you just ran mt login yourself. Approving gives that computer full access to your account."
    )
  ).toBeVisible()
  await expect(page.getByText(/This replaces your key/)).toHaveCount(0)
  // Focus moves to the heading, so Enter alone never approves.
  await expect(page.getByRole("heading", { name: "Approve this login?" })).toBeFocused()
  const approve = page.getByRole("button", { name: "Approve" })
  await expect(approve).not.toBeFocused()
  await shoot(page, "confirm")

  await approve.click()
  await expect(page.getByRole("heading", { name: "Login approved" })).toBeFocused()
  await expect(page.getByText("Return to your terminal")).toBeVisible()
  await shoot(page, "approved")

  const res = await poll(page, login.device_secret)
  expect(res.ok(), await res.text()).toBe(true)
  const issued = (await res.json()) as { api_key: string; key_name: string }
  expect(issued.api_key).toMatch(/^mt_/)
  expect(issued.key_name).toBe(`mt on ${login.machineName}`)

  // Issued: the code no longer works.
  await openWithCode(page, login.login_code)
  await expect(page.getByRole("heading", { name: "This code no longer works" })).toBeVisible()

  await page.goto("/projects")
  await page.getByRole("button", { name: "More" }).first().click()
  await page.getByRole("menuitem", { name: "API keys" }).click()
  await expect(page.getByRole("dialog").getByText(issued.key_name, { exact: true })).toBeVisible()
})

test("deny: mt is refused and the code then shows denied", async ({ page, startLogin }) => {
  const login = await startLogin()
  await openWithCode(page, login.login_code)
  await page.getByRole("button", { name: "Deny" }).click()
  await expect(page.getByRole("heading", { name: "Login denied" })).toBeFocused()

  const res = await poll(page, login.device_secret)
  expect(res.status()).toBe(400)
  expect(((await res.json()) as { error: { code: string } }).error.code).toBe("access_denied")

  // A reload starts over at the code form; typing the code again shows denied.
  await page.reload()
  await expect(page.getByRole("heading", { name: "Sign in to mt" })).toBeVisible()
  await typeCode(page, login.login_code)
  await expect(page.getByRole("heading", { name: "Login denied" })).toBeVisible()
})

test("confirm names the key a repeat login replaces", async ({ page, startLogin, testUser }) => {
  const key = `mt_${randomBytes(32).toString("base64url")}`
  const name = `${E2E_PREFIX} old key ${randomBytes(3).toString("hex")}`
  const db = sql()
  const [row] = await db`
    insert into api_keys (user_id, name, prefix, hash)
    values (${testUser.id}, ${name}, ${key.slice(0, 8)}, ${createHash("sha256").update(key).digest("hex")})
    returning id`
  try {
    const login = await startLogin({ replacesKey: key })
    await openWithCode(page, login.login_code)
    await expect(page.getByText(`This replaces your key ${name}, which will stop working.`)).toBeVisible()
  } finally {
    await db`delete from api_keys where id = ${row.id}`
  }
})

test("expired: the code no longer works", async ({ page, startLogin }) => {
  const login = await startLogin()
  const hash = createHash("sha256").update(login.device_secret).digest("hex")
  await sql()`update cli_logins set expires_at = now() - interval '1 second' where device_secret_hash = ${hash}`
  await openWithCode(page, login.login_code)
  await expect(page.getByRole("heading", { name: "This code no longer works" })).toBeFocused()
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0)
})

test("not found: an unknown code offers the input to try again", async ({ page, startLogin }) => {
  await openWithCode(page, "ZZZZ-ZZZZ")
  await expect(page.getByRole("heading", { name: "We couldn't find that code" })).toBeFocused()
  await expect(page.getByLabel("Login code")).toBeVisible()

  const login = await startLogin()
  await typeCode(page, login.login_code)
  await expect(page.getByRole("heading", { name: "Approve this login?" })).toBeVisible()
})

test("too many tries: wrong codes lock the page for a while", async ({ page, startLogin, testUser }) => {
  const login = await startLogin()
  // Fill this user's wrong-code window (10 minutes, aligned) up to the limit.
  await sql()`
    insert into limit_counters (key, window_start, count)
    values (${`code-miss:${testUser.id}`}, to_timestamp(floor(extract(epoch from now()) / 600) * 600), 10)
    on conflict (key, window_start) do update set count = 10`
  await openWithCode(page, login.login_code)
  await expect(page.getByRole("heading", { name: "Too many tries" })).toBeVisible()
})

test("key limit: at 20 active keys the page asks to revoke one instead of approving", async ({
  page,
  startLogin,
  testUser,
}) => {
  const login = await startLogin()
  const db = sql()
  await db.transaction(
    Array.from({ length: 20 }, (_, i) => {
      const key = `mt_${randomBytes(32).toString("base64url")}`
      return db`
        insert into api_keys (user_id, name, prefix, hash)
        values (${testUser.id}, ${`${E2E_PREFIX} filler ${i}`}, ${key.slice(0, 8)},
                ${createHash("sha256").update(key).digest("hex")})`
    })
  )
  await openWithCode(page, login.login_code)
  await expect(page.getByText(/You have reached the limit of 20 active API keys/)).toBeVisible()
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Deny" })).toBeVisible()
})
