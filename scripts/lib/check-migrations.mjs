// Finds migration statements that would break the code already running in
// production: dropping or renaming a table or column. Migrations are applied
// before the new code is live, so these must ship in a later release than the
// code that stops using the table or column (expand, then contract).
//
// A statement that is safe to ship says so in a comment right above it:
//
//   -- contract: unused since the M8 release
//   DROP TABLE "old_things";

const COMMENT_OR_QUOTED = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"/g
const MARKER = "\u0001"

const DROP_TABLE = /\bdrop\s+table\b/i
const ALTER_TABLE = /\balter\s+table\b/i
// "COLUMN" is optional in Postgres, so rule out everything else ALTER TABLE can drop or rename.
const DROP_COLUMN = /\bdrop\s+(?!(?:constraint|not|default|identity|expression)\b)\S/i
const RENAME = /\brename\s+(?!constraint\b)\S/i

/** Blanks comments and quoted text, keeping every position and line, so keywords inside them never match. */
function mask(sql) {
  return sql.replace(COMMENT_OR_QUOTED, (text) => {
    const isComment = text.startsWith("--") || text.startsWith("/*")
    if (!isComment) return text.replace(/[^\n]/g, "_")
    const blank = text.replace(/[^\n]/g, " ")
    return /^--\s*contract:\s*\S/.test(text) ? MARKER + blank.slice(1) : blank
  })
}

function problemIn(statement) {
  if (DROP_TABLE.test(statement)) return "drops a table"
  if (!ALTER_TABLE.test(statement)) return null
  if (DROP_COLUMN.test(statement)) return "drops a column"
  if (RENAME.test(statement)) return "renames a table or column"
  return null
}

export function findUnmarkedContracts(sql) {
  const found = []
  let start = 0
  for (const statement of mask(sql).split(";")) {
    const problem = statement.includes(MARKER) ? null : problemIn(statement)
    if (problem) {
      const firstWord = start + statement.search(/\S/)
      found.push({ line: sql.slice(0, firstWord).split("\n").length, problem })
    }
    start += statement.length + 1
  }
  return found
}
