import { expect, test } from "./fixtures"

/*
 * Account menu on the home page (M9, AGI-112): every browser test signs in as
 * its own throwaway user, so the real session path renders the user menu on
 * both desktop (1440x900) and phone (390x844) rather than the loading pulse.
 */

test("the account menu shows the signed-in test user on desktop and phone", async ({ page, testUser }) => {
  await page.goto("/")

  const trigger = page.getByRole("button", { name: "Account menu" })
  await expect(trigger).toBeVisible()
  await trigger.click()

  const menu = page.getByRole("menu")
  await expect(menu.getByText(testUser.name, { exact: true })).toBeVisible()
  await expect(menu.getByText(testUser.email, { exact: true })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: "Sign out" })).toBeVisible()
})
