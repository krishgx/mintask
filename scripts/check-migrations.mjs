#!/usr/bin/env node
// Fails when a migration drops or renames a table or column without saying
// that it is safe to. Runs as part of `npm run lint`; see
// lib/check-migrations.mjs for the rule and the comment that allows one.

import { readdirSync, readFileSync } from "node:fs"

import { findUnmarkedContracts } from "./lib/check-migrations.mjs"

const folder = new URL("../drizzle/", import.meta.url)
const problems = readdirSync(folder)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .flatMap((name) =>
    findUnmarkedContracts(readFileSync(new URL(name, folder), "utf8")).map(
      ({ line, problem }) => `drizzle/${name}:${line} ${problem}`,
    ),
  )

if (problems.length > 0) {
  console.error(problems.join("\n"))
  console.error(
    "\nThe code running in production may still use it when the migration is applied." +
      "\nShip the code that stops using it first, and the drop or rename in a later release." +
      '\nIf that release is already out, add "-- contract: <why it is safe>" above the statement.',
  )
  process.exit(1)
}
