import { describe, expect, it } from "vitest"

import { findUnmarkedContracts } from "../../scripts/lib/check-migrations.mjs"

describe("findUnmarkedContracts", () => {
  it.each([
    ['DROP TABLE "old_things";', "drops a table"],
    ['drop table if exists "old_things" cascade;', "drops a table"],
    ['ALTER TABLE "tickets" DROP COLUMN "ref";', "drops a column"],
    ['ALTER TABLE "tickets" DROP "ref";', "drops a column"],
    ['ALTER TABLE "tickets"\n  ADD COLUMN "a" text,\n  DROP COLUMN "ref";', "drops a column"],
    ['ALTER TABLE "tickets" RENAME TO "issues";', "renames a table or column"],
    ['ALTER TABLE "tickets" RENAME COLUMN "ref" TO "code";', "renames a table or column"],
    ['ALTER TABLE "tickets" RENAME "ref" TO "code";', "renames a table or column"],
  ])("flags %s", (sql, problem) => {
    expect(findUnmarkedContracts(sql)).toEqual([{ line: 1, problem }])
  })

  it.each([
    'CREATE TABLE "drop table" ("rename" text);',
    'ALTER TABLE "tickets" ADD COLUMN "count" integer DEFAULT 0 NOT NULL;',
    'ALTER TABLE "tickets" ALTER COLUMN "ref" DROP NOT NULL;',
    'ALTER TABLE "tickets" ALTER COLUMN "ref" DROP DEFAULT;',
    'ALTER TABLE "tickets" DROP CONSTRAINT "tickets_ref_unique";',
    'ALTER TABLE "tickets" RENAME CONSTRAINT "a" TO "b";',
    'ALTER INDEX "a" RENAME TO "b";',
    'DROP INDEX "a";',
    "-- drop table tickets;\nSELECT 1;",
    "/* drop table tickets; */ SELECT 1;",
    "INSERT INTO \"notes\" (\"text\") VALUES ('it''s; drop table tickets;');",
  ])("allows %s", (sql) => {
    expect(findUnmarkedContracts(sql)).toEqual([])
  })

  it("accepts a drop with a contract comment and a reason above it", () => {
    expect(
      findUnmarkedContracts('-- contract: unused since the M8 release\nDROP TABLE "old_things";'),
    ).toEqual([])
  })

  it("does not accept a contract comment without a reason", () => {
    expect(findUnmarkedContracts('-- contract:\nDROP TABLE "old_things";')).toHaveLength(1)
  })

  it("needs a contract comment for each drop, and names the line", () => {
    const sql = [
      "-- contract: unused since the M8 release",
      'DROP TABLE "a";--> statement-breakpoint',
      "",
      'DROP TABLE "b";',
    ].join("\n")
    expect(findUnmarkedContracts(sql)).toEqual([{ line: 4, problem: "drops a table" }])
  })
})
