import { randomInt } from "node:crypto"

import { modelShortName } from "../../src/lib/tickets/model-provider"
import { E2E_PREFIX, expect, signIn, test, type SeedTicket } from "./fixtures"
import type { Page } from "@playwright/test"

/*
 * The Projects page: projects UI spec checks 1 to 4.
 * The empty-state half of check 2 stays manual: the dev account always has
 * real projects, and faking an empty server action response is fragile.
 * The dev account holds other real projects, so tests only compare their own
 * cards and never assume a position in the whole list.
 */

const MODELS = ["claude-opus-4-5", "gpt-5"]

/** One card of each open status, a milestone with 1 of 3 done, and two models. */
const MIXED: SeedTicket[] = [
  { ref: "M1", kind: "milestone", title: "Alpha milestone", milestone: "M1", status: "in_progress", sort_order: 0 },
  { ref: "M1-1", title: "Done child", milestone: "M1", parent: "M1", status: "done", sort_order: 1 },
  { ref: "M1-2", title: "Working child", milestone: "M1", parent: "M1", status: "in_progress", sort_order: 2 },
  { ref: "M1-3", title: "Review child", milestone: "M1", parent: "M1", status: "in_review", sort_order: 3, models: MODELS },
  { ref: "X-1", title: "Loose todo", status: "todo", sort_order: 4 },
  { ref: "X-2", title: "Loose backlog", status: "backlog", sort_order: 5 },
]

function card(page: Page, name: string) {
  return page.getByRole("article").filter({ has: page.getByRole("link", { name, exact: true }) })
}

function randomKey() {
  return Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join("")
}

test("check 1: a card shows the project's progress, milestone, activity and models", async ({ page, makeProject }) => {
  const project = await makeProject(MIXED)
  await page.goto("/projects")
  const item = card(page, project.name)

  await expect(item.getByText(project.key, { exact: true })).toBeVisible()
  await expect(item.getByText("1 of 6 done")).toBeVisible()
  await expect(item.getByRole("img", { name: "1 of 6 tickets done" })).toBeVisible()
  // The open counts are the card's first list; the milestone accordion holds the other.
  const counts = item.getByRole("list").first().getByRole("listitem")
  await expect(counts).toHaveText(["2 in progress", "1 in review", "1 todo", "1 backlog"])

  await expect(item.getByText("Current milestone")).toBeVisible()
  // The showcase comes first; the folded milestone accordion repeats the title.
  await expect(item.getByText("Alpha milestone").first()).toBeVisible()
  await expect(item.getByText("1 of 3", { exact: true })).toBeVisible()

  await expect(item.locator("time")).toHaveText(/^(just now|\dm ago)$/)
  await expect(item.getByText(/^Active /)).toBeVisible()

  const logos = item.getByLabel(/^Models: /)
  await expect(logos).toHaveAttribute("aria-label", `Models: ${MODELS.map(modelShortName).join(", ")}`)
  await expect(logos.locator("svg")).toHaveCount(2)
})

test("check 1: cards are sorted by last activity", async ({ page, makeProject, moveTicket }) => {
  const older = await makeProject([{ ref: "X-1", title: "Older task", status: "todo" }])
  const newer = await makeProject([{ ref: "X-1", title: "Newer task", status: "todo" }])
  const order = async () => {
    await expect(card(page, older.name)).toBeVisible()
    await expect(card(page, newer.name)).toBeVisible()
    const names = await page.getByRole("article").getByRole("link").allTextContents()
    return names.filter((name) => name === older.name || name === newer.name)
  }

  await page.goto("/projects")
  expect(await order()).toEqual([newer.name, older.name])

  await moveTicket(older, "X-1", "in_progress")
  await page.reload()
  expect(await order()).toEqual([older.name, newer.name])
})

test("check 2: a load error shows the error state and Try again loads the projects", async ({
  browser,
  makeProject,
  testUser,
}) => {
  const project = await makeProject()
  // Chrome logs every aborted request as a console error, which the shared
  // console check would count. This test uses its own context and runs the
  // same check, allowing only the aborted requests it causes on purpose.
  const context = await browser.newContext()
  await signIn(context, testUser)
  const errors: string[] = []
  context.on("console", (message) => {
    if (message.type() !== "error") return
    if (message.text() === "Failed to load resource: net::ERR_FAILED" && message.location().url.endsWith("/projects")) return
    errors.push(`console.error: ${message.text()}`)
  })
  context.on("weberror", (error) => errors.push(`page error: ${error.error().message}`))
  try {
    const page = await context.newPage()
    // The page loads its projects through a Next server action: a POST to the
    // page with a `next-action` header. Every action call fails until the error shows.
    let failing = true
    await page.route(
      (url) => url.pathname === "/projects",
      async (route) => {
        const request = route.request()
        if (failing && request.method() === "POST" && (await request.allHeaders())["next-action"]) {
          await route.abort()
          return
        }
        await route.continue()
      }
    )

    await page.goto("/projects")
    const error = page.getByRole("alert").filter({ hasText: "Couldn't load projects" })
    await expect(error).toBeVisible()
    failing = false
    await error.getByRole("button", { name: "Try again" }).click()
    await expect(card(page, project.name)).toBeVisible()
    await expect(error).toHaveCount(0)
  } finally {
    await context.close()
  }
  expect(errors, "console errors or uncaught page errors").toEqual([])
})

test("check 3: creating a project from /projects lands on its page", async ({ page, api }) => {
  const key = randomKey()
  const name = `${E2E_PREFIX} ${key} created in the UI`
  try {
    await page.goto("/projects")
    await page.getByRole("button", { name: "New project" }).click()
    const dialog = page.getByRole("dialog", { name: "New project" })
    await dialog.getByLabel("Name").fill(name)
    await dialog.getByLabel("Key").fill(key)
    await dialog.getByRole("button", { name: "Create project" }).click()

    await expect(page).toHaveURL(new RegExp(`/projects/${key}$`))
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible()
  } finally {
    // An open project page polls for updates and would log a 404 once the project is gone.
    await page.close()
    await api.delete(`/api/v1/projects/${key}`, { headers: { "x-confirm-project": key } })
  }
})

test("check 3: rename from a card's menu updates the list", async ({ page, makeProject }) => {
  const project = await makeProject([{ ref: "X-1", title: "A task", status: "todo" }])
  // The new name keeps the prefix, so a failed run is still swept by global setup.
  const renamed = `${E2E_PREFIX} ${project.key} renamed`
  await page.goto("/projects")

  await page.getByRole("button", { name: `${project.name} options` }).click()
  await page.getByRole("menuitem", { name: "Rename project…" }).click()
  const rename = page.getByRole("dialog", { name: "Rename project" })
  await rename.getByLabel("Name").fill(renamed)
  await rename.getByRole("button", { name: "Save" }).click()
  await expect(rename).toBeHidden()
  await expect(card(page, renamed)).toBeVisible()
  await expect(card(page, project.name)).toHaveCount(0)
})

test("check 3: delete from a card's menu updates the list", async ({ page, makeProject }) => {
  const project = await makeProject([{ ref: "X-1", title: "A task", status: "todo" }])
  await page.goto("/projects")

  await page.getByRole("button", { name: `${project.name} options` }).click()
  await page.getByRole("menuitem", { name: "Delete project…" }).click()
  const remove = page.getByRole("alertdialog", { name: `Delete ${project.name} (${project.key}) and its 1 ticket?` })
  await remove.getByLabel(/to confirm/).fill(project.key)
  await remove.getByRole("button", { name: "Delete project" }).click()
  await expect(card(page, project.name)).toHaveCount(0)
  await expect(remove).toBeHidden({ timeout: 5_000 })
})

test("check 4: a project with no tickets shows its empty card state", { tag: "@smoke" }, async ({ page, makeProject }) => {
  const project = await makeProject()
  await page.goto("/projects")
  const item = card(page, project.name)
  await expect(item.getByText("No tickets yet")).toBeVisible()
  await expect(item.getByRole("img", { name: "0 of 0 tickets done" })).toBeVisible()
  await expect(item.getByText("No milestones yet")).toBeVisible()
  await expect(item.getByText(/^Created /)).toBeVisible()
  await expect(item.getByLabel(/^Models: /)).toHaveCount(0)
})

test("check 4: a project with everything done shows its all-done card state", async ({ page, makeProject }) => {
  const project = await makeProject([
    { ref: "M1", kind: "milestone", title: "Finished milestone", milestone: "M1", status: "done", sort_order: 0 },
    { ref: "M1-1", title: "Finished task", milestone: "M1", parent: "M1", status: "done", sort_order: 1 },
  ])
  await page.goto("/projects")
  const item = card(page, project.name)
  await expect(item.getByText("2 of 2 done")).toBeVisible()
  await expect(item.getByText("All done", { exact: true })).toBeVisible()
  await expect(item.getByText("Nothing open")).toBeVisible()
  await expect(item.getByText("All milestones done")).toBeVisible()
  await expect(item.getByText(/^Active /)).toBeVisible()
})
