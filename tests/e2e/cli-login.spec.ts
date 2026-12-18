import { spawn, type ChildProcess } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { expect, sql, test } from "./fixtures"

/*
 * The whole browser login, end to end (CLI login spec, piece P6): the real
 * `mt login --json --no-browser` runs against the dev server with a temporary
 * HOME, the page opens the link it prints, types the code and approves, and the issued key
 * then works with `mt status` and shows in the API keys dialog.
 *
 * Each test signs in as its own throwaway user (cleaned up afterwards), so
 * this spec runs in parallel across desktop and phone.
 */

const BIN = path.resolve(__dirname, "../../bin/mt.mjs")

type Run = { code: number | null; stdout: string; stderr: string }

/** A clean env for `mt`: no MINTASK_* settings leak in from the test run, except the machine name. */
function mtEnv(home: string, machine: string): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH ?? "", HOME: home, NODE_ENV: "test", MINTASK_MACHINE_NAME: machine }
}

function mt(home: string, machine: string, args: string[]): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn("node", [BIN, ...args], { env: mtEnv(home, machine) })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => (stderr += chunk))
    child.on("error", reject)
    child.on("close", (code) => resolve({ code, stdout, stderr }))
  })
}

test("mt login in the browser: approve, then mt status works and the key shows in the dialog", async ({
  page,
  testUser,
}) => {
  test.setTimeout(120_000)
  const server = process.env.E2E_BASE_URL!
  const machine = `[e2e] ${Math.random().toString(36).slice(2, 10)}`
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mt-e2e-home-"))
  let child: ChildProcess | undefined
  let keyHash: string | undefined

  try {
    child = spawn("node", [BIN, "login", "--json", "--no-browser", "--server", server], { env: mtEnv(home, machine) })
    let stdout = ""
    let stderr = ""
    child.stderr!.on("data", (chunk) => (stderr += chunk))
    const exited = new Promise<number | null>((resolve) => child!.on("close", resolve))
    const firstLine = new Promise<string>((resolve, reject) => {
      child!.stdout!.on("data", (chunk) => {
        stdout += chunk
        const end = stdout.indexOf("\n")
        if (end >= 0) resolve(stdout.slice(0, end))
      })
      child!.on("close", () => reject(new Error(`mt login ended before printing a code: ${stderr}`)))
    })

    const started = JSON.parse(await firstLine) as {
      event: string
      login_code: string
      verification_url: string
      expires_in: number
    }
    expect(started).toEqual({
      event: "code",
      login_code: expect.stringMatching(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/),
      verification_url: `${server}/device`,
      expires_in: expect.any(Number),
    })
    expect(started.expires_in).toBeGreaterThan(0)

    // The link never carries the code: the person types it from the terminal.
    await page.goto(started.verification_url)
    await expect(page.getByRole("heading", { name: "Sign in to mt" })).toBeVisible()
    await page.getByLabel("Login code").fill(started.login_code)
    await page.getByRole("button", { name: "Continue" }).click()
    await expect(page.getByRole("heading", { name: "Approve this login?" })).toBeVisible()
    await expect(page.getByText(started.login_code, { exact: true })).toBeVisible()
    await expect(page.getByText(`A computer calling itself ${machine} wants to sign in to mt`)).toBeVisible()
    await page.getByRole("button", { name: "Approve" }).click()
    await expect(page.getByRole("heading", { name: "Login approved" })).toBeVisible()

    // mt picks the key up on its next poll (every 5 seconds) and exits.
    expect(await exited, stderr).toBe(0)
    const lines = stdout.trim().split("\n")
    expect(lines).toHaveLength(2)
    const done = JSON.parse(lines[1]) as { event: string; server: string; key_name: string; default: boolean }
    expect(done).toMatchObject({ event: "logged_in", server, default: true, replaced_old_key: false })
    expect(done.key_name).toBe(`mt on ${machine}`)
    expect(stdout + stderr).not.toMatch(/mt_[A-Za-z0-9_-]{8,}/)

    // The key was saved for this server; only its hash and prefix leave this file.
    const config = JSON.parse(fs.readFileSync(path.join(home, ".config/mintask/config.json"), "utf8")) as {
      default: string
      servers: Record<string, { api_key: string; key_name: string }>
    }
    expect(config.default).toBe(server)
    const saved = config.servers[server]
    expect(saved.key_name).toBe(done.key_name)
    keyHash = createHash("sha256").update(saved.api_key).digest("hex")
    const prefix = saved.api_key.slice(0, 8)

    const status = await mt(home, machine, ["status", "--server", server])
    expect(status.code, status.stderr).toBe(0)
    expect(status.stdout).toContain(done.key_name)
    expect(status.stdout + status.stderr).not.toMatch(/mt_[A-Za-z0-9_-]{8,}/)

    // The dialog shows the key: its name and prefix pick out this exact row.
    await page.goto("/projects")
    await page.getByRole("button", { name: "More" }).first().click()
    await page.getByRole("menuitem", { name: "API keys" }).click()
    const rows = page
      .getByRole("dialog")
      .getByRole("listitem")
      .filter({ hasText: done.key_name })
      .filter({ hasText: `${prefix}…` })
    await expect(rows).toHaveCount(1)

    // Logout revokes the key on the server.
    const logout = await mt(home, machine, ["logout", "--server", server])
    expect(logout.code, logout.stderr).toBe(0)
    expect(logout.stderr).toBe("")
    const [row] = await sql()`select revoked_at from api_keys where hash = ${keyHash}`
    expect(row.revoked_at).not.toBeNull()
  } finally {
    if (child && child.exitCode === null) child.kill()
    if (keyHash) {
      const db = sql()
      await db.transaction([
        db`delete from cli_logins where api_key_id in
           (select id from api_keys where hash = ${keyHash} and user_id = ${testUser.id})`,
        db`delete from api_keys where hash = ${keyHash} and user_id = ${testUser.id}`,
      ])
    }
    fs.rmSync(home, { recursive: true, force: true })
  }
})
