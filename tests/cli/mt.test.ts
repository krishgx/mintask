import { execFile, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"

import { eq, inArray } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { getDb } from "@/db"
import { apiKeys, authUsers, cliLogins } from "@/db/schema"

import { sweepStale } from "../api/global-cleanup"
import { addApiKey, cleanupUsers, createTestUser, type TestUser } from "../api/helpers"

// Override with MT_TEST_SERVER to test against a server on another port.
const SERVER = process.env.MT_TEST_SERVER ?? "http://localhost:3002"
/** Where `mt` falls back when a test names no server: unreachable, never production. */
const NO_SERVER = "http://127.0.0.1:9"
const BIN = path.resolve(__dirname, "../../bin/mt.mjs")
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "mt-cli-home-"))
// Nothing listens on port 9 (discard), so connections are refused at once.
const UNREACHABLE = "http://127.0.0.1:9"

let user: TestUser
let projectKey = ""
const authUserIds: string[] = []

/** GET /api/v1/me needs an account row behind the key, as a real login has. */
async function addAccount(account: TestUser) {
  authUserIds.push(account.userId)
  await getDb()
    .insert(authUsers)
    .values({ id: account.userId, name: "CLI Person", email: `${account.userId}@example.test` })
  return account
}

type Result = { code: number; stdout: string; stderr: string }
type Opts = {
  key?: string | null
  url?: string | null
  stdin?: string
  home?: string
  model?: string
}

function mt(args: string[], opts: Opts = {}) {
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
    PATH: process.env.PATH ?? "",
    HOME: opts.home ?? HOME,
    MT_TEST_DEFAULT_URL: NO_SERVER,
  }
  const url = opts.url === undefined ? SERVER : opts.url
  if (url) env.MINTASK_URL = url
  if (opts.model !== undefined) env.MINTASK_MODEL = opts.model
  const key = opts.key === undefined ? user.key : opts.key
  if (key) env.MINTASK_API_KEY = key
  return new Promise<Result>((resolve) => {
    const child = execFile("node", [BIN, ...args], { env, timeout: 30_000 }, (error, stdout, stderr) => {
      const code = error ? ((error as { code?: number }).code ?? 1) : 0
      // Killed by the timeout above: say so, since `mt` itself printed nothing.
      const reason = error?.killed ? `${stderr}(no answer in 30 seconds, killed by the test)` : stderr
      resolve({ code: typeof code === "number" ? code : 1, stdout, stderr: reason })
    })
    child.stdin?.end(opts.stdin ?? "")
  })
}

async function ok(args: string[], opts?: Opts) {
  const r = await mt(args, opts)
  if (r.code !== 0) throw new Error(`mt ${args.join(" ")} exited ${r.code}: ${r.stderr}`)
  return r.stdout
}

function expectFail(r: Result, pattern: RegExp) {
  expect(r.code).toBe(1)
  expect(r.stdout).toBe("")
  expect(r.stderr.trim().split("\n")).toHaveLength(1)
  expect(r.stderr).toMatch(/^mt: /)
  expect(r.stderr).toMatch(pattern)
}

const ids = (out: string) =>
  out
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split(/\s+/)[0])

function tempHome(prefix: string) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

beforeAll(async () => {
  try {
    await fetch(`${SERVER}/api/v1/projects`, { signal: AbortSignal.timeout(10_000) })
  } catch {
    throw new Error(`CLI tests need a running dev server at ${SERVER} (start it with: npm run dev)`)
  }
  // The CLI config has no globalSetup: sweep rows left by crashed runs here.
  await sweepStale()
  user = await addAccount(await createTestUser("cli-agent"))
  const letters = Array.from({ length: 4 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26)))
  projectKey = `T${letters.join("")}`
})

afterAll(async () => {
  if (authUserIds.length > 0) {
    await getDb().delete(authUsers).where(inArray(authUsers.id, authUserIds))
  }
  await cleanupUsers()
  fs.rmSync(HOME, { recursive: true, force: true })
})

const configFile = (home: string) => path.join(home, ".config/mintask/config.json")
const readConfig = (home: string) => JSON.parse(fs.readFileSync(configFile(home), "utf8"))

function writeConfig(home: string, config: unknown) {
  fs.mkdirSync(path.dirname(configFile(home)), { recursive: true })
  fs.writeFileSync(configFile(home), JSON.stringify(config))
}

describe("mt cli", () => {
  it("login --with-key saves a 600 config in the new shape and then works with no env key", async () => {
    const home = tempHome("mt-cli-login-")
    try {
      const r = await mt(["login", "--with-key", "--server", SERVER], { key: null, url: null, stdin: `${user.key}\n`, home })
      expect(r.code, r.stderr).toBe(0)
      expect(r.stdout).toBe(`Logged in to ${SERVER} as ${user.userId}@example.test (cli-agent)\n`)
      expect(r.stdout + r.stderr).not.toContain(user.key)
      const file = configFile(home)
      expect(fs.statSync(file).mode & 0o777).toBe(0o600)
      expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700)
      // Written atomically: no temp file is left beside it.
      expect(fs.readdirSync(path.dirname(file))).toEqual(["config.json"])
      expect(readConfig(home)).toEqual({
        default: SERVER,
        servers: { [SERVER]: { api_key: user.key, key_name: "cli-agent" } },
      })
      expect((await mt(["projects"], { key: null, url: null, home })).code).toBe(0)
      expect((await mt(["projects"], { key: null, home })).code).toBe(0)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  it("login with a bad key exits 1 and writes no config", async () => {
    const home = tempHome("mt-cli-badlogin-")
    try {
      const r = await mt(["login", "--with-key"], { key: null, stdin: "mt_notarealkey\n", home })
      expectFail(r, /unauthorized/)
      expect(fs.existsSync(configFile(home))).toBe(false)
      expectFail(await mt(["login", "--with-key"], { key: null, stdin: "\n", home }), /no API key given/)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })


  it("projects is empty, then project add creates and lists a project", async () => {
    expect(await ok(["projects"])).toBe("no projects\n")
    expect(await ok(["project", "add", projectKey.toLowerCase(), "CLI Test"])).toBe(`${projectKey}  CLI Test\n`)
    expect(await ok(["projects"])).toBe(`${projectKey}  CLI Test\n`)
    expectFail(await mt(["project", "add", projectKey, "Dup"]), /.+/)
    expectFail(await mt(["project", "add", "x", "Bad"]), /.+/)
  })

  it("add creates tickets with flags and prints their line", async () => {
    const a = await ok(["add", "Foundation", "--project", projectKey, "--milestone", "M0", "--kind", "milestone", "--ref", "M0"])
    expect(a).toMatch(new RegExp(`^${projectKey}-1 +backlog +M0 +M0 +Foundation\\n$`))
    const b = await ok([
      "add", "db roles", "--project", projectKey, "--milestone", "M0", "--kind", "brief", "--ref", "M0-2",
      "--parent", "M0", "--brief", "briefs/M0-2.md", "--body", "Short markdown.", "--status", "todo",
    ])
    expect(b).toMatch(new RegExp(`^${projectKey}-2 +todo +M0 +M0-2 +db roles\\n$`))
    const c = await ok(["add", "plain task", "--project", projectKey, "--priority", "Low", "--due", "2026-06-01"])
    expect(c).toMatch(new RegExp(`^${projectKey}-3 +backlog +- +- +plain task\\n$`))
    expectFail(await mt(["add", "no project"]), /.+/)
    expectFail(await mt(["add", "x", "--project", projectKey, "--priority", "urgent"]), /unknown priority/)
    expectFail(await mt(["add", "x", "--project", projectKey, "--due", "2026-02-30"]), /invalid due date/)
  })

  it("show works by number and by KEY:ref", async () => {
    const byNum = await ok(["show", `${projectKey}-2`])
    const byRef = await ok(["show", `${projectKey}:M0-2`])
    expect(byRef).toBe(byNum)
    expect(byNum).toMatch(/^\S+ +todo +M0 +M0-2 +db roles\n/)
    expect(byNum).toMatch(/^kind +brief$/m)
    expect(byNum).toMatch(new RegExp(`^parent +${projectKey}-1 +Foundation$`, "m"))
    expect(byNum).toMatch(/^brief +briefs\/M0-2\.md$/m)
    expect(byNum).toContain("Short markdown.")
    expect(byNum).toMatch(/^priority +-$/m)
    expect(byNum).toMatch(/^due +-$/m)
    const dated = await ok(["show", `${projectKey}-3`])
    expect(dated).toMatch(/^priority +low$/m)
    expect(dated).toMatch(/^due +2026-06-01$/m)
    const parent = await ok(["show", `${projectKey}-1`])
    expect(parent).toContain("children (1):")
    expect(parent).toMatch(new RegExp(`${projectKey}-2 +todo +M0 +M0-2 +db roles`))
    expectFail(await mt(["show", `${projectKey}-999`]), /.+/)
  })

  it("list filters by project, status, milestone, kind, q and --mine-open", async () => {
    const p = ["list", "--project", projectKey]
    expect(ids(await ok(p)).sort()).toEqual([`${projectKey}-1`, `${projectKey}-2`, `${projectKey}-3`])
    expect(ids(await ok([...p, "--status", "todo"]))).toEqual([`${projectKey}-2`])
    expect(ids(await ok([...p, "--status", "todo,backlog"]))).toHaveLength(3)
    expect(ids(await ok([...p, "--milestone", "M0"])).sort()).toEqual([`${projectKey}-1`, `${projectKey}-2`])
    expect(ids(await ok([...p, "--kind", "task"]))).toEqual([`${projectKey}-3`])
    expect(ids(await ok([...p, "--q", "roles"]))).toEqual([`${projectKey}-2`])
    expect(ids(await ok([...p, "--priority", "low,high"]))).toEqual([`${projectKey}-3`])
    expect(ids(await ok([...p, "--mine-open"]))).toEqual([`${projectKey}-2`])
    expect(await ok([...p, "--q", "zzz-no-match"])).toBe("no tickets\n")
    expectFail(await mt(["list", "--mine-open", "--status", "todo"]), /mine-open/)
  })

  it("move changes status, accepts in-progress, rejects unknown status", async () => {
    const out = await ok(["move", `${projectKey}-2`, "in-progress"])
    expect(out).toMatch(new RegExp(`^${projectKey}-2 +in_progress +M0 +M0-2 +db roles\\n$`))
    expectFail(await mt(["move", `${projectKey}-2`, "bogus"]), /.+/)
    expect(await ok(["list", "--project", projectKey, "--mine-open"])).toContain("in_progress")
  })

  it("edit changes fields and clears them with an empty string", async () => {
    const t = `${projectKey}-2`
    const e1 = await ok(["edit", t, "--title", "db roles and RLS", "--pr", "https://github.com/acme/x/pull/4"])
    expect(e1).toMatch(/db roles and RLS\n$/)
    expect(await ok(["show", t])).toMatch(/^pr +https:\/\/github\.com\/acme\/x\/pull\/4$/m)
    await ok(["edit", t, "--pr", "", "--brief", "", "--milestone", ""])
    const shown = await ok(["show", t])
    expect(shown).toMatch(/^pr +-$/m)
    expect(shown).toMatch(/^brief +-$/m)
    expect(shown).toMatch(/^milestone +-$/m)
    await ok(["edit", t, "--priority", "high", "--due", "2026-12-31"])
    const dated = await ok(["show", t])
    expect(dated).toMatch(/^priority +high$/m)
    expect(dated).toMatch(/^due +2026-12-31$/m)
    await ok(["edit", t, "--priority", "", "--due", ""])
    const cleared = await ok(["show", t])
    expect(cleared).toMatch(/^priority +-$/m)
    expect(cleared).toMatch(/^due +-$/m)
    expectFail(await mt(["edit", t, "--due", "2026-13-01"]), /invalid due date/)
    expectFail(await mt(["edit", t]), /nothing to change/)
  })

  it("link --pr attaches a pull request", async () => {
    const url = "https://github.com/acme/x/pull/9"
    const out = await ok(["link", `${projectKey}-3`, "--pr", url])
    expect(out).toMatch(new RegExp(`^${projectKey}-3 .*plain task\\npr +${url.replaceAll(".", "\\.")}\\n$`))
    expectFail(await mt(["link", `${projectKey}-3`]), /.+/)
  })

  it("note records the key name as author and show lists it", async () => {
    const out = await ok(["note", `${projectKey}-2`, "Opened PR, waiting on review."])
    expect(out).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d +cli-agent +Opened PR, waiting on review\.\n$/)
    const shown = await ok(["show", `${projectKey}-2`])
    expect(shown).toContain("notes (1):")
    expect(shown).toMatch(/cli-agent +Opened PR, waiting on review\./)
  })

  it("board prints status counts and open tickets by milestone", async () => {
    const out = await ok(["board", "--project", projectKey])
    expect(out.split("\n")[0]).toBe("backlog 2  todo 0  in_progress 1  in_review 0  done 0")
    expect(out).toMatch(/^M0 +\(1 open\)$/m)
    expect(out).toMatch(/^no milestone +\(2 open\)$/m)
    expect(out.indexOf("M0  (")).toBeLessThan(out.indexOf("no milestone"))
    expect(out).toMatch(new RegExp(`^  ${projectKey}-2 +in_progress`, "m"))
  })

  it("import dry-run writes nothing, import creates, and a re-run is a no-op", async () => {
    const plan = {
      project: projectKey,
      tickets: [
        { ref: "I0", kind: "milestone", title: "Imported milestone", milestone: "I0" },
        { ref: "I0-1", kind: "brief", title: "Imported brief", milestone: "I0", parent: "I0", sort_order: 1 },
      ],
    }
    const file = path.join(HOME, "plan.json")
    fs.writeFileSync(file, JSON.stringify(plan))

    const dry = await ok(["import", file, "--dry-run"])
    expect(dry.split("\n")[0]).toBe("dry run: created 2, updated 0, unchanged 0")
    expect(dry).toMatch(/^I0 +- +created$/m)
    expect(await ok(["list", "--project", projectKey, "--milestone", "I0"])).toBe("no tickets\n")

    const real = await ok(["import", file])
    expect(real.split("\n")[0]).toBe("created 2, updated 0, unchanged 0")
    expect(real).toMatch(new RegExp(`^I0-1 +${projectKey}-\\d+ +created$`, "m"))

    const again = await ok(["import", file])
    expect(again.split("\n")[0]).toBe("created 0, updated 0, unchanged 2")
    expect(again).not.toMatch(/created$/m)

    const bad = path.join(HOME, "bad.json")
    fs.writeFileSync(bad, "{nope")
    expectFail(await mt(["import", bad]), /not valid JSON/)
    expectFail(await mt(["import", path.join(HOME, "missing.json")]), /.+/)
  })

  it("--json prints only parseable API JSON", async () => {
    const list = JSON.parse(await ok(["list", "--project", projectKey, "--json"]))
    expect(list.tickets.length).toBeGreaterThanOrEqual(3)
    const projects = JSON.parse(await ok(["projects", "--json"]))
    expect(projects.projects[0].key).toBe(projectKey)
    const show = JSON.parse(await ok(["show", `${projectKey}-2`, "--json"]))
    expect(show.notes.length).toBe(1)
  })

  it("--help works for the global command and every subcommand without a key", async () => {
    const g = await mt(["--help"], { key: null })
    expect(g.code).toBe(0)
    expect(g.stdout).toMatch(/^usage: mt <command>/m)
    for (const cmd of ["login", "use", "logout", "status", "projects", "list", "ready", "show", "add", "move", "edit", "link", "note", "rm", "import", "board"]) {
      const r = await mt([cmd, "--help"], { key: null })
      expect(r.code, cmd).toBe(0)
      expect(r.stdout, cmd).toMatch(new RegExp(`^usage: mt ${cmd}`))
    }
    for (const sub of ["add", "rename", "delete"]) {
      const pa = await mt(["project", sub, "--help"], { key: null })
      expect(pa.code, sub).toBe(0)
      expect(pa.stdout, sub).toMatch(new RegExp(`^usage: mt project ${sub}`))
    }
  })

  it("errors exit 1 with one stderr line and empty stdout", async () => {
    expectFail(await mt(["nonsense"]), /unknown command/)
    expectFail(await mt(["list", "--bogus"]), /unknown flag/)
    expectFail(await mt(["show"]), /.+/)
    expectFail(await mt(["projects"], { key: null }), /no API key/)
  })

  it("rm without --yes fails on a non-TTY; with --yes deletes and children are unparented", async () => {
    expectFail(await mt(["rm", `${projectKey}-3`]), /--yes/)
    expect(await ok(["show", `${projectKey}-3`])).toContain("plain task")

    expect(await ok(["rm", `${projectKey}-1`, "--yes"])).toBe(`deleted ${projectKey}-1\n`)
    expectFail(await mt(["show", `${projectKey}-1`]), /.+/)
    expect(await ok(["show", `${projectKey}-2`])).toMatch(/^parent +-$/m)
    expect(await ok(["rm", `${projectKey}-3`, "--yes"])).toBe(`deleted ${projectKey}-3\n`)
  })

  it("project rename keeps the key; project delete needs --yes off a TTY and removes the tickets", async () => {
    // Differs from projectKey in its last letter, so the two never collide.
    const key = `${projectKey.slice(0, 4)}${projectKey.endsWith("Z") ? "Y" : "Z"}`
    await ok(["project", "add", key, "Short lived"])
    await ok(["add", "first", "--project", key])
    await ok(["add", "second", "--project", key])

    expect(await ok(["project", "rename", key.toLowerCase(), "Renamed project"])).toBe(
      `${key}  Renamed project\n`
    )
    expect(await ok(["projects"])).toMatch(new RegExp(`^${key} +Renamed project$`, "m"))
    expect(await ok(["show", `${key}-1`])).toContain("first")
    expectFail(await mt(["project", "rename", key, "   "]), /name cannot be empty/)
    expectFail(await mt(["project", "rename", "NOPEQ", "x"]), /not found/)

    expectFail(await mt(["project", "delete", key]), /--yes/)
    expect(await ok(["projects"])).toContain(key)
    // The server itself refuses a delete without X-Confirm-Project; mt sends it.
    const raw = await fetch(`${SERVER}/api/v1/projects/${key}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${user.key}` },
      signal: AbortSignal.timeout(10_000),
    })
    expect(raw.status).toBe(428)
    expect(((await raw.json()) as { error: { code: string } }).error.code).toBe("confirmation_required")
    expect(await ok(["projects"])).toContain(key)
    expect(await ok(["project", "delete", key, "--yes"])).toBe(`deleted ${key} and 2 tickets\n`)
    expect(await ok(["projects"])).not.toContain(key)
    expectFail(await mt(["show", `${key}-1`]), /.+/)
    expectFail(await mt(["project", "delete", key, "--yes"]), /not found/)
    expectFail(await mt(["project", "delete", "x1", "--yes"]), /invalid project key/)
    expectFail(await mt(["project", "nope"]), /unknown command 'project nope'/)
  })

  it("an unreachable URL gives a clear one-line message", async () => {
    expectFail(await mt(["projects"], { url: "http://127.0.0.1:9" }), /cannot reach http:\/\/127\.0\.0\.1:9/)
  })

  it("--model and MINTASK_MODEL record the model on tickets and notes", async () => {
    type Shown = { ticket: { model: string | null }; notes: { text: string; model: string | null }[] }
    const show = async (id: string) => JSON.parse(await ok(["show", id, "--json"])) as Shown

    const added = await ok(["add", "model task", "--project", projectKey, "--model", "claude-opus-5-5", "--json"])
    const id = (JSON.parse(added) as { ticket: { key: string } }).ticket.key
    expect((await show(id)).ticket.model).toBe("claude-opus-5-5")

    await ok(["move", id, "todo", "--model", "gpt-5.1"])
    expect((await show(id)).ticket.model).toBe("gpt-5.1")

    await ok(["note", id, "flag note", "--model", "gemini-3-pro"])
    await ok(["note", id, "env note"], { model: "claude-sonnet-5" })
    await ok(["note", id, "flag beats env", "--model", "o4-mini"], { model: "claude-sonnet-5" })
    await ok(["note", id, "no model"], { model: "" })
    const shown = await show(id)
    const byText = Object.fromEntries(shown.notes.map((n) => [n.text, n.model]))
    expect(byText["flag note"]).toBe("gemini-3-pro")
    expect(byText["env note"]).toBe("claude-sonnet-5")
    expect(byText["flag beats env"]).toBe("o4-mini")
    expect(byText["no model"]).toBeNull()
    // A note without a model leaves the ticket's model as the last one named.
    expect(shown.ticket.model).toBe("o4-mini")

    const human = await ok(["show", id])
    expect(human).toMatch(/^model +o4-mini$/m)
    expect(human).toMatch(/cli-agent \(gemini-3-pro\) +flag note/)
    expect(human).toMatch(/cli-agent +no model/)

    expectFail(await mt(["note", id, "bad model", "--model=has space"]), /X-Mintask-Model: use 1 to 64 characters/)
    expectFail(await mt(["move", id, "done"], { model: "x".repeat(65) }), /X-Mintask-Model: use 1 to 64 characters/)
    expect((await show(id)).notes.map((n) => n.text)).not.toContain("bad model")

    expect(await ok(["rm", id, "--yes"])).toBe(`deleted ${id}\n`)
  })

  it("--blocked-by sets and clears blockers, show lists both sides, ready lists what can start", async () => {
    type Added = { ticket: { key: string; blocked_by: string[]; blocked: boolean } }
    const add = async (title: string, ...flags: string[]) =>
      (JSON.parse(await ok(["add", title, "--project", projectKey, "--milestone", "B1", ...flags, "--json"])) as Added)
        .ticket
    const a = await add("blocker A", "--status", "todo")
    const b = await add("blocker B", "--status", "todo")
    const c = await add("waits on both", "--status", "todo", "--blocked-by", `${a.key}, ${b.key}`)
    await add("B1 milestone", "--kind", "milestone", "--status", "todo")
    await add("parked", "--status", "backlog")
    expect(c.blocked_by).toEqual([a.key, b.key])
    expect(c.blocked).toBe(true)

    const shownC = await ok(["show", c.key])
    expect(shownC).toContain("blocked by (2):")
    expect(shownC).toMatch(new RegExp(`^  ${a.key} +todo +blocker A$`, "m"))
    expect(shownC).toMatch(new RegExp(`^  ${b.key} +todo +blocker B$`, "m"))
    expect(shownC).not.toContain("blocks (")
    const shownA = await ok(["show", a.key])
    expect(shownA).toContain("blocks (1):")
    expect(shownA).toMatch(new RegExp(`^  ${c.key} +todo +waits on both$`, "m"))
    expect(shownA).not.toContain("blocked by (")

    const ready = ["ready", "--project", projectKey.toLowerCase(), "--milestone", "B1"]
    expect(ids(await ok(ready)).sort()).toEqual([a.key, b.key].sort())
    await ok(["move", a.key, "in_review"])
    expect(ids(await ok(ready))).toEqual([b.key])
    await ok(["move", b.key, "done"])
    expect(ids(await ok(ready))).toEqual([c.key])
    expect(await ok(["ready", "--project", projectKey, "--milestone", "ZZ9"])).toBe(
      `nothing ready in ${projectKey} ZZ9\n`
    )
    const readyJson = JSON.parse(await ok([...ready, "--json"])) as Record<string, unknown>
    const listJson = JSON.parse(await ok(["list", "--project", projectKey, "--json"])) as Record<string, unknown>
    expect(Object.keys(readyJson).sort()).toEqual(Object.keys(listJson).sort())
    expect((readyJson.tickets as { key: string }[]).map((t) => t.key)).toEqual([c.key])
    expectFail(await mt(["ready"]), /--project is required/)

    const cleared = JSON.parse(await ok(["edit", c.key, "--blocked-by", "", "--json"])) as Added
    expect(cleared.ticket.blocked_by).toEqual([])
    expect(cleared.ticket.blocked).toBe(false)
    expect(await ok(["show", c.key])).not.toContain("blocked by (")
    const reset = JSON.parse(await ok(["edit", c.key, "--blocked-by", a.key, "--json"])) as Added
    expect(reset.ticket.blocked_by).toEqual([a.key])
  })

  it("a revoked key exits 1 with the unauthorized message", async () => {
    const extra = await createTestUser("revoke-me")
    expect((await mt(["projects"], { key: extra.key })).code).toBe(0)
    await getDb().update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, extra.keyId))
    const r = await mt(["projects"], { key: extra.key })
    expectFail(r, /unauthorized/)
    expect(r.stderr).not.toContain(extra.key)
  })
})

/*
 * A stand-in for a second mintask server on this machine. It records every
 * request, so a test can prove which key (if any) reached it.
 */
const FAKE_KEY = `mt_${"f".repeat(43)}`

async function startFakeServer() {
  const seen: { method: string; path: string; auth: string | undefined }[] = []
  // `limited` makes that path answer 429 the way a firewall does: plain text, not JSON.
  const state = { healthy: true, limited: null as null | "/api/health" | "/api/v1/me" }
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method ?? "", path: req.url ?? "", auth: req.headers.authorization })
    const send = (status: number, body?: unknown) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(body === undefined ? "" : JSON.stringify(body))
    }
    if (req.url === state.limited) {
      res.writeHead(429, { "content-type": "text/plain", "retry-after": "30" })
      return res.end("Too Many Requests")
    }
    if (req.url === "/api/health") return send(state.healthy ? 200 : 503, { ok: state.healthy })
    if (req.headers.authorization !== `Bearer ${FAKE_KEY}`) {
      return send(401, { error: { code: "unauthorized", message: "Missing, unknown or revoked API key" } })
    }
    if (req.url === "/api/v1/me" && req.method === "GET") {
      return send(200, {
        user: { name: "Fake Person", email: "fake@example.test" },
        key: { name: "fake-key", created_at: new Date().toISOString() },
      })
    }
    if (req.url === "/api/v1/me/key" && req.method === "DELETE") return send(204)
    if (req.url === "/api/v1/projects") return send(200, { projects: [] })
    send(404, { error: { code: "not_found", message: "Not found" } })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { url, seen, state, close: () => new Promise((resolve) => server.close(resolve)) }
}

describe("mt servers", () => {
  let fake: Awaited<ReturnType<typeof startFakeServer>>
  let envUser: TestUser
  const homes: string[] = []

  beforeAll(async () => {
    fake = await startFakeServer()
    envUser = await addAccount(await createTestUser("env-key"))
  })

  afterAll(async () => {
    await fake?.close()
    for (const home of homes) fs.rmSync(home, { recursive: true, force: true })
  })

  function home() {
    const dir = tempHome("mt-cli-servers-")
    homes.push(dir)
    return dir
  }

  /** A home logged in to the dev server (the default) and to the fake server. */
  async function loggedInHome() {
    const dir = home()
    await ok(["login", "--with-key", "--server", SERVER], { key: null, url: null, stdin: user.key, home: dir })
    const r = await mt(["login", "--with-key", "--server", fake.url], { key: null, url: null, stdin: FAKE_KEY, home: dir })
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout).toBe(`Logged in to ${fake.url} as fake@example.test (fake-key)\n`)
    expect(r.stdout + r.stderr).not.toContain(FAKE_KEY)
    return dir
  }

  type Status = {
    ok: boolean
    servers: {
      server: string
      default: boolean
      health: string
      ok: boolean
      user: { name: string; email: string } | null
      key: { name: string } | null
    }[]
  }

  async function status(args: string[], opts: Opts) {
    const r = await mt(["status", "--json", ...args], opts)
    return { code: r.code, json: JSON.parse(r.stdout) as Status, stderr: r.stderr }
  }

  it("an old { url, api_key } config keeps working and the next login rewrites it in the new shape", async () => {
    const dir = home()
    writeConfig(dir, { url: `${SERVER}/`, api_key: user.key })
    const opts = { key: null, url: null, home: dir }
    expect((await mt(["projects"], opts)).code).toBe(0)
    const s = await status([], opts)
    expect(s.code, s.stderr).toBe(0)
    expect(s.json.servers).toMatchObject([{ server: SERVER, default: true, key: { name: "cli-agent" } }])

    const second = await addApiKey(user.userId, "second-key")
    await ok(["login", "--with-key"], { ...opts, stdin: `${second.key}\n` })
    expect(readConfig(dir)).toEqual({
      default: SERVER,
      servers: { [SERVER]: { api_key: second.key, key_name: "second-key" } },
    })
  })

  it("--server beats MINTASK_URL beats the default, and a key never goes to another server", async () => {
    const dir = await loggedInHome()
    expect(readConfig(dir).default).toBe(SERVER)
    fake.seen.length = 0

    // MINTASK_API_KEY with no MINTASK_URL belongs to the default server.
    let s = await status([], { key: envUser.key, url: null, home: dir })
    expect(s.json.servers).toMatchObject([{ server: SERVER, default: true, key: { name: "env-key" } }])
    s = await status(["--server", fake.url], { key: envUser.key, url: null, home: dir })
    expect(s.code, s.stderr).toBe(0)
    expect(s.json.servers).toMatchObject([{ server: fake.url, default: false, key: { name: "fake-key" } }])
    expect((await mt(["projects", "--server", fake.url], { key: envUser.key, url: null, home: dir })).code).toBe(0)

    // MINTASK_URL beats the default; --server beats MINTASK_URL, with that server's saved key.
    s = await status([], { key: null, url: fake.url, home: dir })
    expect(s.json.servers).toMatchObject([{ server: fake.url, key: { name: "fake-key" } }])
    s = await status(["--server", SERVER], { key: envUser.key, url: fake.url, home: dir })
    expect(s.json.servers).toMatchObject([{ server: SERVER, key: { name: "cli-agent" } }])

    // URLs match after tidying: case, trailing slash and path do not matter.
    const messy = `${fake.url.replace("http://", "HTTP://")}/some/path/`
    expect((await mt(["projects", "--server", messy], { key: envUser.key, url: null, home: dir })).code).toBe(0)

    // No saved key for a server: fail without sending the env key anywhere.
    expectFail(
      await mt(["projects", "--server", UNREACHABLE], { key: envUser.key, url: null, home: dir }),
      /no API key for http:\/\/127\.0\.0\.1:9/
    )

    expect(fake.seen.length).toBeGreaterThan(0)
    expect(new Set(fake.seen.map((r) => r.auth).filter(Boolean))).toEqual(new Set([`Bearer ${FAKE_KEY}`]))
  })

  it("login keeps the default, --default and mt use change it, and use refuses unsaved servers", async () => {
    const dir = await loggedInHome()
    const opts = { key: null, url: null, home: dir }
    expect(await ok(["use", `${fake.url}/`], opts)).toBe(`Default server is now ${fake.url}\n`)
    expect(readConfig(dir).default).toBe(fake.url)
    expect((await status([], opts)).json.servers[0].server).toBe(fake.url)

    expectFail(await mt(["use", UNREACHABLE], opts), /not a saved server/)
    expect(readConfig(dir).default).toBe(fake.url)

    await ok(["login", "--with-key"], { ...opts, url: SERVER, stdin: user.key })
    expect(readConfig(dir).default).toBe(fake.url)
    await ok(["login", "--with-key", "--default", "--url", SERVER], { ...opts, stdin: user.key })
    expect(readConfig(dir).default).toBe(SERVER)
  })

  it("status exits 0 for a good key and 1 for a revoked key, a down server or an unreachable one", async () => {
    const good = await mt(["status"], { key: null, url: null, home: await loggedInHome() })
    expect(good.code, good.stderr).toBe(0)
    expect(good.stdout).toMatch(new RegExp(`^server +${SERVER}$`, "m"))
    expect(good.stdout).toMatch(/^default +yes$/m)
    expect(good.stdout).toMatch(/^health +ok$/m)
    expect(good.stdout).toMatch(/^user +CLI Person <.+@example\.test>$/m)
    expect(good.stdout).toMatch(/^key +cli-agent$/m)

    const revoked = await addApiKey(user.userId, "revoke-me")
    const revokedHome = home()
    writeConfig(revokedHome, { default: SERVER, servers: { [SERVER]: { api_key: revoked.key, key_name: "revoke-me" } } })
    const opts = { key: null, url: null, home: revokedHome }
    expect((await mt(["status"], opts)).code).toBe(0)
    await getDb().update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, revoked.keyId))
    const bad = await mt(["status"], opts)
    expect(bad.code).toBe(1)
    expect(bad.stdout).toMatch(/^health +ok$/m)
    expect(bad.stdout).toMatch(/^key +rejected/m)
    expect(bad.stdout + bad.stderr).not.toContain(revoked.key)

    const downHome = home()
    writeConfig(downHome, { default: UNREACHABLE, servers: { [UNREACHABLE]: { api_key: FAKE_KEY, key_name: "x" } } })
    const down = await mt(["status"], { key: null, url: null, home: downHome })
    expect(down.code).toBe(1)
    expect(down.stdout).toMatch(/^health +unreachable$/m)

    const fakeHome = await loggedInHome()
    fake.state.healthy = false
    try {
      const sick = await mt(["status", "--server", fake.url], { key: null, url: null, home: fakeHome })
      expect(sick.code).toBe(1)
      expect(sick.stdout).toMatch(/^health +unhealthy/m)
    } finally {
      fake.state.healthy = true
    }
  })

  it("status shows a rate limited server apart from an unhealthy one and exits 1", async () => {
    const dir = await loggedInHome()
    const opts = { key: null, url: null, home: dir }
    try {
      for (const limited of ["/api/health", "/api/v1/me"] as const) {
        fake.state.limited = limited
        const r = await mt(["status", "--server", fake.url], opts)
        expect(r.code, limited).toBe(1)
        expect(r.stdout).toMatch(/^health +rate limited, try again shortly$/m)
        expect(r.stdout).toMatch(/^problem +.*rate limited, try again shortly$/m)
        const s = await status(["--server", fake.url], opts)
        expect(s.code).toBe(1)
        expect(s.json.servers[0]).toMatchObject({ health: "rate_limited", ok: false })
      }
    } finally {
      fake.state.limited = null
    }
  })

  it("status --all checks every saved server and fails if any one fails", async () => {
    const dir = await loggedInHome()
    const opts = { key: null, url: null, home: dir }
    let s = await status(["--all"], opts)
    expect(s.code, s.stderr).toBe(0)
    expect(s.json.ok).toBe(true)
    expect(s.json.servers.map((x) => x.server).sort()).toEqual([SERVER, fake.url].sort())

    const config = readConfig(dir)
    config.servers[UNREACHABLE] = { api_key: FAKE_KEY, key_name: "x" }
    writeConfig(dir, config)
    s = await status(["--all"], opts)
    expect(s.code).toBe(1)
    expect(s.json.ok).toBe(false)
    expect(s.json.servers).toHaveLength(3)
    expect(s.json.servers.find((x) => x.server === UNREACHABLE)).toMatchObject({ ok: false, health: "unreachable" })
    expect(s.json.servers.filter((x) => x.ok)).toHaveLength(2)
  })

  it("logout revokes the key and removes the server; a failed revoke is reported but still removes it", async () => {
    const dir = home()
    const opts = { key: null, url: null, home: dir }
    const leaving = await addApiKey(user.userId, "logout-me")
    await ok(["login", "--with-key", "--server", SERVER], { ...opts, stdin: leaving.key })
    const out = await mt(["logout"], opts)
    expect(out.code, out.stderr).toBe(0)
    expect(out.stdout).toBe(`Logged out of ${SERVER}\n`)
    expect(out.stdout + out.stderr).not.toContain(leaving.key)
    const me = await fetch(`${SERVER}/api/v1/me`, {
      headers: { authorization: `Bearer ${leaving.key}` },
      signal: AbortSignal.timeout(10_000),
    })
    expect(me.status).toBe(401)
    expect(readConfig(dir)).toEqual({ default: null, servers: {} })
    expectFail(await mt(["logout"], opts), /not logged in/)

    writeConfig(dir, {
      default: SERVER,
      servers: {
        [SERVER]: { api_key: user.key, key_name: "cli-agent" },
        [UNREACHABLE]: { api_key: FAKE_KEY, key_name: "x" },
      },
    })
    const offline = await mt(["logout", "--server", UNREACHABLE], opts)
    expect(offline.code).toBe(0)
    expect(offline.stderr).toMatch(/could not revoke/)
    expect(offline.stdout + offline.stderr).not.toContain(FAKE_KEY)
    expect(readConfig(dir)).toEqual({
      default: SERVER,
      servers: { [SERVER]: { api_key: user.key, key_name: "cli-agent" } },
    })
  })
})

/**
 * Browser login: mt starts a login and prints the code, the test approves or
 * denies it in the database the way /device would, and mt picks up the result.
 */
describe("mt login in the browser", () => {
  const homes: string[] = []
  const loginIds: string[] = []

  afterAll(async () => {
    if (loginIds.length > 0) await getDb().delete(cliLogins).where(inArray(cliLogins.id, loginIds))
    for (const home of homes) fs.rmSync(home, { recursive: true, force: true })
  })

  function home() {
    const dir = tempHome("mt-cli-browser-")
    homes.push(dir)
    return dir
  }

  /** The machine name every login here sends, so the test's keys are easy to tell apart. */
  const MACHINE = `cli-test ${Math.random().toString(36).slice(2, 10)}`

  /**
   * Runs mt login and hands back its first stdout line as soon as it appears.
   * It passes --no-browser unless `browser` is set; then MT_TEST_PRINT_BROWSER
   * makes mt print the link it would open on stderr instead of opening it.
   */
  function startLogin(args: string[], dir: string, server = SERVER, { browser = false } = {}) {
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: "test",
      PATH: process.env.PATH ?? "",
      HOME: dir,
      MT_TEST_DEFAULT_URL: NO_SERVER,
      MINTASK_MACHINE_NAME: MACHINE,
      ...(browser ? { MT_TEST_PRINT_BROWSER: "1", DISPLAY: ":0" } : {}),
    }
    const flags = browser ? [] : ["--no-browser"]
    const child = spawn("node", [BIN, "login", ...flags, "--server", server, ...args], { env })
    child.stdin.end()
    let stdout = ""
    let stderr = ""
    let gotFirst: (line: string) => void = () => {}
    let noFirst: (error: Error) => void = () => {}
    const first = new Promise<string>((resolve, reject) => {
      gotFirst = resolve
      noFirst = reject
    })
    child.stdout.on("data", (chunk) => {
      stdout += chunk
      const end = stdout.indexOf("\n")
      if (end >= 0) gotFirst(stdout.slice(0, end))
    })
    child.stderr.on("data", (chunk) => (stderr += chunk))
    const timer = setTimeout(() => child.kill(), 45_000)
    const done = new Promise<Result>((resolve) => {
      child.on("close", (code) => {
        clearTimeout(timer)
        noFirst(new Error(`mt login printed nothing and exited ${code}: ${stderr}`))
        resolve({ code: code ?? 1, stdout, stderr })
      })
    })
    return { first, done }
  }

  type CodeEvent = { event: string; login_code: string; verification_url: string; expires_in: number }

  async function startJson(args: string[], dir: string) {
    const run = startLogin(["--json", ...args], dir)
    const event = JSON.parse(await run.first) as CodeEvent
    return { ...run, event }
  }

  const codeHash = (code: string) =>
    createHash("sha256").update(code.toUpperCase().replace(/[^A-Z0-9]/g, "")).digest("hex")

  /** Sets the login behind a code the way /device does on Approve or Deny. */
  async function decide(code: string, status: "approved" | "denied") {
    const rows = await getDb()
      .update(cliLogins)
      .set({ status, userId: user.userId })
      .where(eq(cliLogins.loginCodeHash, codeHash(code)))
      .returning({ id: cliLogins.id })
    expect(rows).toHaveLength(1)
    loginIds.push(rows[0].id)
  }

  const jsonLines = (stdout: string) =>
    stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>)

  async function meStatus(key: string) {
    const r = await fetch(`${SERVER}/api/v1/me`, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000),
    })
    return r.status
  }

  it("--json prints the code first and the outcome last, saves a working key and never prints it", async () => {
    const dir = home()
    const run = await startJson([], dir)
    expect(run.event).toEqual({
      event: "code",
      login_code: expect.stringMatching(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/),
      verification_url: `${SERVER}/device`,
      expires_in: 600,
    })
    await decide(run.event.login_code, "approved")
    const r = await run.done
    expect(r.code, r.stderr).toBe(0)
    expect(r.stderr).toBe("")

    const config = readConfig(dir)
    const saved = config.servers[SERVER]
    expect(saved.api_key).toMatch(/^mt_/)
    expect(saved.key_name).toBe(`mt on ${MACHINE}`)
    expect(config.default).toBe(SERVER)
    expect(fs.statSync(configFile(dir)).mode & 0o777).toBe(0o600)
    expect(r.stdout + r.stderr).not.toContain(saved.api_key)

    const lines = jsonLines(r.stdout)
    expect(lines).toHaveLength(2)
    expect(lines[1]).toEqual({
      event: "logged_in",
      server: SERVER,
      user: { name: "CLI Person", email: `${user.userId}@example.test` },
      key_name: saved.key_name,
      default: true,
      replaced_old_key: false,
    })
    expect(await meStatus(saved.api_key)).toBe(200)
  })

  it("plain mode shows the link and the code to type, then who logged in", async () => {
    const dir = home()
    const run = startLogin([], dir)
    const line = await run.first
    const code = new RegExp(`^Open ${SERVER}/device and type this code: ([A-Z2-9]{4}-[A-Z2-9]{4})$`).exec(line)?.[1]
    expect(code, line).toBeTruthy()
    await decide(code!, "approved")
    const r = await run.done
    expect(r.code, r.stderr).toBe(0)
    const saved = readConfig(dir).servers[SERVER]
    expect(r.stdout).toBe(
      [
        `Open ${SERVER}/device and type this code: ${code}`,
        `Logged in to ${SERVER} as ${user.userId}@example.test (${saved.key_name})`,
        "",
      ].join("\n")
    )
    expect(r.stdout + r.stderr).not.toContain(saved.api_key)
  })

  it("replaces the saved key for the server and mt revokes the old one, keeps another default, and --default takes it over", async () => {
    const dir = home()
    const old = await addApiKey(user.userId, "old-cli-key")
    writeConfig(dir, {
      default: UNREACHABLE,
      servers: {
        [UNREACHABLE]: { api_key: FAKE_KEY, key_name: "x" },
        [SERVER]: { api_key: old.key, key_name: "old-cli-key" },
      },
    })

    const kept = await startJson([], dir)
    await decide(kept.event.login_code, "approved")
    const r1 = await kept.done
    expect(r1.code, r1.stderr).toBe(0)
    expect(r1.stderr).toBe("")
    expect(jsonLines(r1.stdout)[1]).toMatchObject({ event: "logged_in", default: false, replaced_old_key: true })
    const first = readConfig(dir)
    expect(first.default).toBe(UNREACHABLE)
    expect(first.servers[UNREACHABLE].api_key).toBe(FAKE_KEY)
    expect(first.servers[SERVER].api_key).not.toBe(old.key)
    expect(await meStatus(old.key)).toBe(401)

    const taken = await startJson(["--default"], dir)
    await decide(taken.event.login_code, "approved")
    const r2 = await taken.done
    expect(r2.code, r2.stderr).toBe(0)
    expect(jsonLines(r2.stdout)[1]).toMatchObject({ event: "logged_in", default: true, replaced_old_key: true })
    const second = readConfig(dir)
    expect(second.default).toBe(SERVER)
    expect(await meStatus(first.servers[SERVER].api_key)).toBe(401)
    expect(await meStatus(second.servers[SERVER].api_key)).toBe(200)
  })

  it("a denied login exits 1 with one stderr line and an error event, saving nothing", async () => {
    const dir = home()
    const run = await startJson([], dir)
    await decide(run.event.login_code, "denied")
    const r = await run.done
    expect(r.code).toBe(1)
    expect(r.stderr).toMatch(/^mt: .*denied.*\n$/)
    const lines = jsonLines(r.stdout)
    expect(lines).toHaveLength(2)
    expect(lines[1]).toMatchObject({ event: "error", code: "access_denied" })
    expect(fs.existsSync(configFile(dir))).toBe(false)
  })

  it("an expired login exits 1 with an error event", async () => {
    const dir = home()
    const run = await startJson([], dir)
    const rows = await getDb()
      .update(cliLogins)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(cliLogins.loginCodeHash, codeHash(run.event.login_code)))
      .returning({ id: cliLogins.id })
    loginIds.push(...rows.map((row) => row.id))
    const r = await run.done
    expect(r.code).toBe(1)
    expect(r.stderr).toMatch(/^mt: .*expired.*\n$/)
    expect(jsonLines(r.stdout)[1]).toMatchObject({ event: "error", code: "expired_token" })
    expect(fs.existsSync(configFile(dir))).toBe(false)
  })

  const OLD_KEY = `mt_${"o".repeat(43)}`
  const NEW_KEY = `mt_${"n".repeat(43)}`

  /**
   * A stand-in login server. It starts a login whose link `link(url)` makes;
   * with `issue` every poll gets NEW_KEY, else access_denied, so mt ends at once.
   * GET /me with NEW_KEY answers `me`, DELETE /me/key with OLD_KEY answers
   * `revoke`, and every request is recorded.
   */
  async function fakeLoginServer({
    link = (url: string) => `${url}/device`,
    issue = false,
    me = 200,
    revoke = 204,
    ownsOld = true,
  }: { link?: (url: string) => string; issue?: boolean; me?: number; revoke?: number; ownsOld?: boolean } = {}) {
    let url = ""
    let started: Record<string, unknown> = {}
    const seen: { method: string; path: string; auth: string | undefined }[] = []
    const server = http.createServer((req, res) => {
      let body = ""
      req.on("data", (chunk) => (body += chunk))
      req.on("end", () => {
        const auth = req.headers.authorization
        seen.push({ method: req.method ?? "", path: req.url ?? "", auth })
        const send = (status: number, data?: unknown) => {
          res.writeHead(status, { "content-type": "application/json" })
          res.end(data === undefined ? "" : JSON.stringify(data))
        }
        const failure = (status: number) =>
          send(status, { error: { code: status === 401 ? "unauthorized" : "internal", message: `Fake HTTP ${status}` } })
        if (req.url === "/api/v1/cli-login") {
          started = JSON.parse(body)
          return send(200, {
            device_secret: "s".repeat(43),
            login_code: "ABCD-EFGH",
            verification_url: link(url),
            expires_in: 60,
            interval: 1,
          })
        }
        if (req.url === "/api/v1/cli-login/token") {
          if (!issue) return send(400, { error: { code: "access_denied", message: "Denied." } })
          return send(200, {
            api_key: NEW_KEY,
            key_name: "mt on fake",
            user: { name: "Fake Person", email: "fake@example.test" },
            replaces_key: ownsOld,
          })
        }
        if (req.url === "/api/v1/me" && req.method === "GET" && auth === `Bearer ${NEW_KEY}`) {
          if (me !== 200) return failure(me)
          return send(200, { user: { name: "Fake Person", email: "fake@example.test" }, key: { name: "mt on fake" } })
        }
        if (req.url === "/api/v1/me/key" && req.method === "DELETE" && auth === `Bearer ${OLD_KEY}`) {
          return revoke === 204 ? send(204) : failure(revoke)
        }
        failure(401)
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    return {
      url,
      seen,
      started: () => started,
      close: () => new Promise((resolve) => server.close(resolve)),
    }
  }

  /** A home whose only saved login is OLD_KEY on `url`. */
  function homeWithOldKey(url: string) {
    const dir = home()
    writeConfig(dir, { default: url, servers: { [url]: { api_key: OLD_KEY, key_name: "old" } } })
    return dir
  }

  it("opens only a link on the server it logs in to, and sends MINTASK_MACHINE_NAME", async () => {
    const same = await fakeLoginServer()
    try {
      const r = await startLogin([], home(), same.url, { browser: true }).done
      expect(r.code).toBe(1)
      expect(r.stderr).toBe(`mt: test: would open ${same.url}/device\nmt: the login was denied in the browser\n`)
      expect(same.started().machine_name).toBe(MACHINE)
    } finally {
      await same.close()
    }

    const foreign = await fakeLoginServer({ link: () => "https://elsewhere.example/device" })
    try {
      const r = await startLogin([], home(), foreign.url, { browser: true }).done
      expect(r.code).toBe(1)
      expect(r.stdout).toContain("Open https://elsewhere.example/device and type this code: ABCD-EFGH")
      expect(r.stderr).not.toContain("would open")
      expect(r.stderr).toContain(`mt: warning: the login link is not on ${foreign.url}; not opening it\n`)
    } finally {
      await foreign.close()
    }
  })

  it("a new key that cannot be confirmed keeps the old key, revokes nothing and exits 1", async () => {
    const fake = await fakeLoginServer({ issue: true, me: 500 })
    try {
      const dir = homeWithOldKey(fake.url)
      const before = readConfig(dir)
      const r = await startLogin(["--json"], dir, fake.url).done
      expect(r.code).toBe(1)
      expect(r.stderr).toMatch(/^mt: could not confirm the new key on .*kept the old key.*API keys dialog.*\n$/)
      expect(jsonLines(r.stdout).at(-1)).toMatchObject({ event: "error", code: "key_check_failed" })
      expect(readConfig(dir)).toEqual(before)
      expect(fake.started().replaces_key).toBe(OLD_KEY)
      expect(fake.seen.some((req) => req.method === "DELETE")).toBe(false)
      expect(r.stdout + r.stderr).not.toContain(NEW_KEY)
      expect(r.stdout + r.stderr).not.toContain(OLD_KEY)
    } finally {
      await fake.close()
    }
  })

  it("a failed revoke of the old key warns, keeps the new key and exits 0; a 401 counts as revoked", async () => {
    const fake = await fakeLoginServer({ issue: true, revoke: 500 })
    try {
      const dir = homeWithOldKey(fake.url)
      const r = await startLogin(["--json"], dir, fake.url).done
      expect(r.code, r.stderr).toBe(0)
      expect(r.stderr).toMatch(/^mt: warning: the old key on .* is still active .*API keys dialog\n$/)
      expect(jsonLines(r.stdout).at(-1)).toMatchObject({ event: "logged_in", replaced_old_key: false })
      expect(readConfig(dir).servers[fake.url]).toEqual({ api_key: NEW_KEY, key_name: "mt on fake" })
      expect(fake.seen).toContainEqual({ method: "DELETE", path: "/api/v1/me/key", auth: `Bearer ${OLD_KEY}` })
      expect(r.stdout + r.stderr).not.toContain(NEW_KEY)
      expect(r.stdout + r.stderr).not.toContain(OLD_KEY)
    } finally {
      await fake.close()
    }

    const gone = await fakeLoginServer({ issue: true, revoke: 401 })
    try {
      const r = await startLogin(["--json"], homeWithOldKey(gone.url), gone.url).done
      expect(r.code, r.stderr).toBe(0)
      expect(r.stderr).toBe("")
      expect(jsonLines(r.stdout).at(-1)).toMatchObject({ event: "logged_in", replaced_old_key: true })
    } finally {
      await gone.close()
    }
  })

  it("leaves an old key of another account active and says so", async () => {
    const fake = await fakeLoginServer({ issue: true, ownsOld: false })
    try {
      const dir = homeWithOldKey(fake.url)
      const r = await startLogin(["--json"], dir, fake.url).done
      expect(r.code, r.stderr).toBe(0)
      expect(r.stderr).toMatch(/^mt: note: the old key saved for .* belongs to another account, so it was left active\n$/)
      expect(jsonLines(r.stdout).at(-1)).toMatchObject({ event: "logged_in", replaced_old_key: false })
      expect(fake.seen.some((s) => s.method === "DELETE")).toBe(false)
      expect(readConfig(dir).servers[fake.url]).toEqual({ api_key: NEW_KEY, key_name: "mt on fake" })
      expect(r.stdout + r.stderr).not.toContain(OLD_KEY)
    } finally {
      await fake.close()
    }
  })

  it("stops at the expiry even when the server keeps saying pending, and slows down when told", async () => {
    const polls: number[] = []
    let started: Record<string, unknown> = {}
    let url = ""
    const server = http.createServer((req, res) => {
      let body = ""
      req.on("data", (chunk) => (body += chunk))
      req.on("end", () => {
        const send = (status: number, data: unknown) => {
          res.writeHead(status, { "content-type": "application/json" })
          res.end(JSON.stringify(data))
        }
        if (req.url === "/api/v1/cli-login") {
          started = JSON.parse(body)
          return send(200, {
            device_secret: "s".repeat(43),
            login_code: "ABCD-EFGH",
            verification_url: `${url}/device`,
            expires_in: 4,
            interval: 1,
          })
        }
        polls.push(Date.now())
        if (polls.length === 1) {
          return send(400, { error: { code: "slow_down", message: "Polling too fast.", interval: 2 } })
        }
        send(400, { error: { code: "authorization_pending", message: "Waiting." } })
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      const startedAt = Date.now()
      const r = await startLogin(["--json"], home(), url).done
      expect(r.code).toBe(1)
      expect(r.stderr).toMatch(/^mt: .*expired.*\n$/)
      expect(jsonLines(r.stdout)[1]).toMatchObject({ event: "error", code: "expired_token" })
      expect(Date.now() - startedAt).toBeLessThan(10_000)
      expect(polls.length).toBe(2)
      expect(polls[1] - polls[0]).toBeGreaterThanOrEqual(1900)
      expect(started.machine_name).toBe(MACHINE)
      expect(started.replaces_key ?? null).toBeNull()
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  /**
   * A login server that lets `answer` reply to each poll, given its number
   * from 1; a login lasts `expiresIn` seconds and polls every second. GET /me
   * accepts NEW_KEY. Poll times are recorded.
   */
  async function pollingServer(
    answer: (poll: number, res: http.ServerResponse, req: http.IncomingMessage) => void,
    expiresIn = 30,
  ) {
    const polls: number[] = []
    let url = ""
    const server = http.createServer((req, res) => {
      req.resume()
      req.on("end", () => {
        const send = (status: number, data: unknown) => {
          res.writeHead(status, { "content-type": "application/json" })
          res.end(JSON.stringify(data))
        }
        if (req.url === "/api/v1/cli-login") {
          return send(200, {
            device_secret: "s".repeat(43),
            login_code: "ABCD-EFGH",
            verification_url: `${url}/device`,
            expires_in: expiresIn,
            interval: 1,
          })
        }
        if (req.url === "/api/v1/cli-login/token") {
          polls.push(Date.now())
          return answer(polls.length, res, req)
        }
        if (req.url === "/api/v1/me" && req.headers.authorization === `Bearer ${NEW_KEY}`) {
          return send(200, { user: { name: "Fake Person", email: "fake@example.test" }, key: { name: "mt on fake" } })
        }
        send(401, { error: { code: "unauthorized", message: "No." } })
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    return { url, polls, close: () => new Promise((resolve) => server.close(resolve)) }
  }

  const issued = (res: http.ServerResponse) => {
    res.writeHead(200, { "content-type": "application/json" })
    res.end(
      JSON.stringify({
        api_key: NEW_KEY,
        key_name: "mt on fake",
        user: { name: "Fake Person", email: "fake@example.test" },
        replaces_key: false,
      }),
    )
  }

  /** A 429 as a firewall sends it: plain text, with Retry-After when given. */
  const limited = (res: http.ServerResponse, retryAfter?: string) => {
    res.writeHead(429, { "content-type": "text/plain", ...(retryAfter ? { "retry-after": retryAfter } : {}) })
    res.end("Too Many Requests")
  }

  const invalidGrant = (res: http.ServerResponse) => {
    res.writeHead(400, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: { code: "invalid_grant", message: "No longer valid." } }))
  }

  it("keeps polling through 429 replies and logs in", async () => {
    const fake = await pollingServer((poll, res) => {
      if (poll === 1) return limited(res, "1")
      if (poll === 2) {
        res.writeHead(429, { "content-type": "application/json", "retry-after": "1" })
        return res.end(JSON.stringify({ error: { code: "rate_limited", message: "Slow down." } }))
      }
      issued(res)
    })
    try {
      const dir = home()
      const r = await startLogin(["--json"], dir, fake.url).done
      expect(r.code, r.stderr).toBe(0)
      expect(jsonLines(r.stdout).at(-1)).toMatchObject({ event: "logged_in" })
      expect(fake.polls).toHaveLength(3)
      expect(readConfig(dir).servers[fake.url]).toEqual({ api_key: NEW_KEY, key_name: "mt on fake" })
    } finally {
      await fake.close()
    }
  })

  it("waits the Retry-After of a 429, and a huge one only until the login expires", async () => {
    const fake = await pollingServer((poll, res) => limited(res, poll === 1 ? "2" : "3600"), 4)
    try {
      const startedAt = Date.now()
      const r = await startLogin(["--json"], home(), fake.url).done
      expect(r.code).toBe(1)
      expect(jsonLines(r.stdout).at(-1)).toMatchObject({ event: "error", code: "expired_token" })
      expect(Date.now() - startedAt).toBeLessThan(10_000)
      expect(fake.polls).toHaveLength(2)
      expect(fake.polls[1] - fake.polls[0]).toBeGreaterThanOrEqual(1900)
    } finally {
      await fake.close()
    }
  })

  it("after a 429 without Retry-After waits 5 seconds longer than before", async () => {
    const fake = await pollingServer((_poll, res) => limited(res), 4)
    try {
      const r = await startLogin(["--json"], home(), fake.url).done
      expect(r.code).toBe(1)
      expect(jsonLines(r.stdout).at(-1)).toMatchObject({ event: "error", code: "expired_token" })
      // Polled at 1 s, then would wait 6 s: past the 4 s expiry.
      expect(fake.polls).toHaveLength(1)
    } finally {
      await fake.close()
    }
  })

  it("names the key to revoke when the reply with the key was lost", async () => {
    const fake = await pollingServer((poll, res, req) => {
      if (poll === 1) return req.socket.destroy()
      invalidGrant(res)
    })
    try {
      const r = await startLogin(["--json"], home(), fake.url).done
      expect(r.code).toBe(1)
      expect(r.stderr).toBe(
        `mt: the reply with the new key was lost; if a key named "mt on ${MACHINE}" shows "Never used" in the API keys dialog, revoke it, then run mt login again\n`,
      )
      expect(jsonLines(r.stdout).at(-1)).toMatchObject({ event: "error", code: "invalid_grant" })
    } finally {
      await fake.close()
    }

    const plain = await pollingServer((_poll, res) => invalidGrant(res))
    try {
      const r = await startLogin(["--json"], home(), plain.url).done
      expect(r.code).toBe(1)
      expect(r.stderr).toBe("mt: this login is no longer valid (run mt login again)\n")
    } finally {
      await plain.close()
    }
  })
})
