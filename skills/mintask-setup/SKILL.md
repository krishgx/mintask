---
name: mintask-setup
description: Set up and track work in mintask tickets with the `mt` CLI. Use when the user mentions mintask, tickets, the board, a ticket id like MT-12 or CB:M0-2, asks to set up mintask or ticket tracking for a repo, or asks to find, pick up, create, move, note, link a PR to, plan or import tickets, or when a project's CLAUDE.md, AGENTS.md or GEMINI.md says work is tracked in mintask.
allowed-tools: Bash(grep:*), Bash(mt status:*), Bash(mt login:*), Bash(mt projects:*), Bash(mt list:*), Bash(mt ready:*), Bash(mt show:*), Bash(mt board:*), Bash(mt status:*), Bash(mt login:*), Bash(mt add:*), Bash(mt move:*), Bash(mt edit:*), Bash(mt link:*), Bash(mt note:*), Bash(mt help:*), Bash(mt --help), Bash(mt --version)
---

# mintask tickets

mintask is a ticket board the user and their AI agents share.
You work with it through `mt`, a command-line tool that calls the mintask tickets API with the user's API key.
Everything you do shows up on the user's board right away, with your notes signed by the API key's name.

## 1. Check the connection first

Run this once at the start of a session:

```sh
mt projects --json
```

| Result | Meaning | What to do |
| --- | --- | --- |
| A `projects` list | Connected. | Carry on. |
| `command not found: mt` | `mt` is not installed. | Ask the user to run `npm link` in their mintask repo, or use `node <mintask repo>/bin/mt.mjs` in place of `mt`. |
| `mt: no API key ...` | Not logged in to that server. | Start a browser login yourself, as below. |
| `mt: unauthorized ...` | The API key is revoked, or it is from another server. | Run `mt status --all` to see each saved server and whether its key works. To use another saved server, pass `--server URL`. If the key for this server is rejected, start a browser login, as below. |
| `mt: cannot reach <url>` | The server is down or the URL is wrong. | For a local server, ask the user to start it. Otherwise report the URL you tried. |

To log in, run this in the background (it waits up to 10 minutes for the user):

```sh
mt login --json --no-browser
```

Read its first line, `{"event":"code","login_code":...,"verification_url":...}`, and give the user both the link and the login code.
Ask them to open the link, type the login code there, check that the page names their computer, and click **Approve**.
The link never carries the code, so always give the code too.
Then wait for the final line: `{"event":"logged_in",...}` means you are connected, and `{"event":"error",...}` means the login was denied, expired, or the new key did not work.
Logging in again replaces the server's old key, and `mt` revokes the old key only after the new one works.
If `mt` warns that the old key is still active, tell the user they can revoke it in the app's API keys dialog.
The API key goes straight from the server into the config file; you never see it.
Add `--server URL` to log in to a server other than the default server; it does not change the default server.

Never ask the user to paste an API key into the chat, and never print, log, echo or commit one.
Never read or print `~/.config/mintask/config.json`, which holds the API keys.

A server is one running copy of mintask, named by its URL; the live site and a local copy are two servers, and a key from one never works on the other.
The config file keeps one API key per server and a default server.
A command uses `--server URL` first, then `MINTASK_URL`, then the default server, then `https://mintask.vercel.app`.
`mt status` shows the server a command would use, its health, the signed-in user and the API key name, and exits with 1 when anything is wrong.

## 2. Find the right project

Every ticket belongs to a project with a short permanent key, like `MT` or `CB`.
Pick the project in this order:

1. A line in the repo's instruction file (`CLAUDE.md`, `AGENTS.md` or `GEMINI.md`), such as `mintask project: MT`.
2. A project key the user names, or the prefix of a ticket id they mention.
3. `mt projects`: if there is exactly one project, use it.
4. Otherwise ask the user which project.

If the repo has no `mintask project:` line yet, offer to add one with section 8.

Pass `--project KEY` on `list` and `board` so you never act on another project's tickets.

## 3. Concepts

- **Ticket id**: `KEY-NUMBER` like `MT-12`, or `KEY:REF` like `MT:M1-2`. Both work everywhere an id is asked for.
- **Status**: `backlog`, `todo`, `in_progress`, `in_review`, `done`. Spellings like `in-progress` also work.
- **Kind**: `milestone`, `brief`, `task` (default), `bug`.
- **Priority**: `low`, `medium`, `high`, or none.
- **Due date**: `YYYY-MM-DD`, and it must be a real calendar date.
- **Milestone**: a free text label like `M1`, used for grouping.
- **Parent**: tickets can nest, usually tasks under a milestone ticket. A milestone ticket shows progress counted from its children.
- **Blocker**: a ticket in the same project that must be cleared before another ticket can start. A blocker is **cleared** when it is `in_review` or `done`. A ticket with any blocker not cleared is **blocked**.
- **Ready**: a `todo` ticket, not a milestone, that is not blocked. `mt ready` lists them.
- **Ref**: an optional stable key like `M1-2`, unique in a project, used by imports and `KEY:REF` ids.
- **Body**: Markdown. The app renders it.
- **Notes**: an append-only log on each ticket. This is how you and the user talk about a ticket.
- There is no assignee. "Open work" means `todo`, `in_progress` and `in_review`. A ticket in `in_progress` is usually being worked on by someone already.

## 4. Commands

Add `--json` to any command whenever you need to read the output in code.
It prints only the raw API JSON.
Exit code 0 means success, and 1 means failure with one line on stderr starting with `mt: `.
Add `--server URL` to any command to use a server other than the default server, for example to read production with `mt projects --server https://mintask.vercel.app`.
Never change the default server (`mt use`, `mt login --default`) unless the user asks.

```sh
mt status                                     # server, health, user and API key name; exit 1 if anything is wrong
mt status --all                               # the same for every saved server
```

### Read

```sh
mt projects                                   # list projects
mt board --project MT                         # count per status, then open tickets by milestone
mt list --project MT --mine-open              # open work: todo, in_progress, in_review
mt list --project MT --status todo,backlog --priority high
mt list --project MT --milestone M1 --kind bug
mt list --project MT --q "login"              # text search in title, body and ref
mt ready --project MT                         # tickets you can start now: todo, not blocked
mt ready --project MT --milestone M1          # the same, for one milestone
mt show MT-12                                 # fields, body, blockers, children and notes
```

JSON shapes:

- `mt list --json` and `mt ready --json` give `{ "tickets": [ ticket, ... ] }`.
- `mt show --json` gives `{ "ticket", "parent", "children", "blockers", "blocks", "notes" }`. `blockers` are the tickets it waits on, and `blocks` the tickets waiting on it.
- A note has `id`, `author`, `text`, `model` and `created_at`. Its words are in `text`; only tickets have a `body`.
- `mt projects --json` gives `{ "projects": [ { "key", "name", ... } ] }`.
- A ticket has `key`, `project`, `number`, `ref`, `kind`, `title`, `body`, `status`, `priority`, `due_date`, `milestone`, `parent`, `blocked_by` (blocker ids), `blocked` (true or false), `brief_path`, `pr_url`, `created_at`, `updated_at`, `done_at`, `progress`, `child_count` and `note_count`.

### Write

```sh
mt add "Fix login redirect" --project MT --kind bug --priority high \
  --milestone M2 --parent MT-2 --due 2026-12-20 --body "Steps to reproduce: ..."
mt move MT-12 in_progress
mt note MT-12 "Started. Plan: fix the redirect in proxy, then add a test." --model claude-opus-5-5
mt edit MT-12 --priority medium --due 2026-12-24
mt edit MT-12 --body "$(cat notes/MT-12.md)"  # replaces the whole body
mt edit MT-12 --blocked-by MT-10,MT:M2-1      # replaces the whole blocker list
mt edit MT-12 --blocked-by ""                 # clears it
mt edit MT-12 --pr ""                         # an empty value clears an optional field
mt link MT-12 --pr https://github.com/org/repo/pull/42
```

- New tickets start as `task` in `backlog` unless you pass `--kind` or `--status`.
- `--parent` takes `MT-3`, `MT:M1` or a bare ref like `M1`.
- `--blocked-by` on `mt add` and `mt edit` takes a comma-separated list of the same forms, in the same project.
  A ticket blocking itself, a blocker from another project, and a loop (A waits on B, B waits on A) are refused, and the message names the loop.
- `mt edit` needs at least one flag and cannot change status. Use `mt move` for status.
- Quote every text value. Write a value that starts with a dash as `--body=-text`.
- Always name your own model id on writes, so the board shows which model made each change.
  Pass `--model claude-opus-5-5` to `mt add`, `move`, `edit`, `link`, `note` and `import`, or set `MINTASK_MODEL=claude-opus-5-5` once per session if your shell keeps env vars between commands.
  Use your real model id, not the example.

### Plan many tickets at once

For a plan with more than a few tickets, write a JSON file and import it:

```json
{
  "project": "MT",
  "tickets": [
    { "ref": "M3", "kind": "milestone", "title": "Offline mode", "milestone": "M3", "body": "Goal: ..." },
    { "ref": "M3-1", "kind": "task", "title": "Cache tickets locally", "milestone": "M3", "parent": "M3", "priority": "high", "sort_order": 1 },
    { "ref": "M3-2", "kind": "task", "title": "Sync queue", "milestone": "M3", "parent": "M3", "sort_order": 2, "blocked_by": ["M3-1"] }
  ]
}
```

```sh
mt import plan.json --dry-run   # always first; show the user the result
mt import plan.json             # only after the user agrees
```

- Each item needs `ref` and `title`. Optional: `kind`, `status`, `priority`, `due_date`, `milestone`, `parent` (a ref), `blocked_by` (a list of refs), `brief_path`, `pr_url`, `body`, `sort_order`.
- Tickets are matched by `ref`. A new ref creates a ticket. An existing ref is updated, but its status never changes.
- `blocked_by` refs can point to tickets in the same file or already in the project. Leaving it out keeps a ticket's blockers, and `[]` clears them. Loops are refused before anything is written.
- The import is all or nothing, and re-running it is safe.
- Up to 1,000 items per file.

### Destructive commands

```sh
mt rm MT-12 --yes                 # deletes the ticket and its notes; children stay, unparented
mt project delete MT --yes        # deletes the project and every ticket in it
```

Only run these when the user has asked for that exact deletion in this conversation.
Show what will be deleted first (`mt show`, or `mt board --project` for a project), and get a clear yes.
There is no undo.
Never run `mt project add`, `mt project rename` or `mt project delete` unless the user asked.

## 5. How to work a ticket

The user watches the board to follow your work, so keep it in step with what you are doing.
Update it at the moment each thing happens, not in a batch at the end.

### 5a. Before you start

1. **Find the ticket.** Use the ticket the user named.
   If the user asked for work without naming a ticket, search for it with `mt list --project MT --q "<words>"`.
   If there is no matching ticket, create one with `mt add ... --status todo` and tell the user its id.
   If the user asked you to pick work, use `mt ready --project MT --json`, then prefer higher priority, then earlier due dates.
   Never start a blocked ticket; finish or ask about its blockers first.
   Skip tickets already `in_progress` unless the user pointed you at one, because someone else is probably on them.
2. **Read it.** `mt show MT-12`. Read the body, the parent, the children and every note before you start.
   If the ticket has a `brief` path, read that file in the repo too.

### 5b. Board updates

| Moment | Status | Note | Commands |
| --- | --- | --- | --- |
| You start a ticket | `in_progress` | Your plan, in one or two sentences | `mt move MT-12 in_progress`, then `mt note MT-12 "Started. Plan: ..."` |
| Real progress: a decision, a blocker, or a finished part | unchanged | What happened and why it matters | `mt note MT-12 "..."` |
| You are blocked and need the user | unchanged | What blocks you and what you need | `mt note MT-12 "Blocked: ..."`, then ask the user |
| Work is ready for the user to check | `in_review` | What changed, how it was tested, and anything left | `mt link MT-12 --pr <url>` if there is a pull request, then `mt move MT-12 in_review` and `mt note` |
| The user approves | `done` | Optional, only if there is something worth recording | `mt move MT-12 done` |
| The user asks for changes | `in_progress` | The changes asked for | `mt move MT-12 in_progress`, then `mt note` |
| Part or all of the work gets put off | `backlog` for put-off work | Why it was put off | Whole ticket: `mt move MT-12 backlog` and `mt note`. Only part: `mt add` a new `backlog` ticket for that part with the same milestone and parent, and note its id on the original |
| You find new work outside this ticket | New ticket | What, where, and how to reproduce | `mt add "<title>" --project MT --status backlog --body "..."` (add `--kind bug` for a bug, use `--status todo` if the current work needs it), then tell the user its id |
| You stop before finishing | unchanged | Where things stand and what comes next | `mt note MT-12 "Stopping: ..."` |

### 5c. Rules

- **Done needs the user.** Move a ticket to `done` only after the user approves it in the conversation, or tells you its pull request is merged.
  Finishing the code, passing tests or opening a pull request is not approval: stop at `in_review`.
- **Notes are for real events.** Do not add a note for every command or file you touch.
  Three to six notes on a normal ticket is plenty.
- **Don't fix outside work silently.** File it as its own ticket, so the board shows it.
- **Orchestrated work.** When an orchestrator runs subagents (agentfw), the orchestrator owns every board update. Subagents report back and do not move or note tickets.
- **One ticket at a time.** Have at most one ticket `in_progress` at once, unless the user asked for parallel work.
- **Name your model.** Every write in the table above carries your model id, through `MINTASK_MODEL` or `--model`.
- **Check that updates land.** If an `mt` command fails, fix the cause (section 7) and retry once, then tell the user the board is out of date.

## 6. Writing good tickets and notes

- Titles are short and start with a verb or a noun phrase: "Fix login redirect", "Table view sorting".
- Bodies say the goal, the acceptance checks, and any links. Use Markdown lists.
- Notes are one to three sentences in plain words, written for the next person, who may be another agent.
- Never put secrets, keys, passwords or personal data in tickets or notes.

## 7. Troubleshooting

| Error on stderr | Fix |
| --- | --- |
| `mt: Ticket MT-99 not found` | Wrong id or wrong project. Run `mt list --project MT --q <words>`. |
| `mt: unknown status ...`, `mt: unknown priority ...` or `mt: invalid due date ...` | Use one of the values in section 3. |
| `mt: unknown flag --x for mt <command>` | That command does not take that flag. Run `mt help <command>`. |
| `mt: refusing to delete without --yes ...` | You tried a destructive command. See section 4 before adding `--yes`. |
| A `409` conflict message | The project key or ref is taken. Pick another, or update the existing ticket. |
| A `422` validation message | The message names the bad field. Fix that field and retry once. |
| `mt: cannot reach <url>` | See section 1. Do not retry in a loop. |
| `mt: no API key for <url> ...` or `mt: unauthorized ...` | Run `mt status --all` to see which servers are saved and which keys work, then see section 1. |
| A ticket or project you expect is missing | You may be on another server. Run `mt status` to see which one, and pass `--server URL` for the right one. |

For anything not covered here, run `mt help <command>`.

## 8. Connect the agent's instruction files

Agents read an instruction file at the start of every session.
Adding the tracking rules there is what makes every later session keep the board updated without being asked.
Offer this whenever the user sets up mintask for a repo, after `make-tickets` publishes a plan, or when a repo has no `mintask project:` line yet.
Always ask first, and never write to these files without a yes.

### 8a. Pick the project for this repo

When setting up a repo, always ask which project it should use, even if only one project exists, because a new repo usually wants its own.
Offer each existing project from `mt projects`, plus **New project** with a suggested key and name taken from the repo's folder name (for example `WEB` and "Website" for a `website` folder).
Create a new project with `mt project add KEY "Name"` only after the user confirms both, because the key can never change.
Skip this question only when the user already named the project.

### 8b. Find the files in use

| Level | Claude Code | Codex and most other agents | Gemini CLI |
| --- | --- | --- | --- |
| Project (repo root) | `CLAUDE.md` | `AGENTS.md` | `GEMINI.md` |
| Global (all repos) | `~/.claude/CLAUDE.md` | `~/.codex/AGENTS.md` | `~/.gemini/GEMINI.md` |

- Use only files that already exist, plus the one your own agent reads.
  Do not create files for agents the user does not use.
- If a file only imports another one (for example `CLAUDE.md` containing `@AGENTS.md`), write to the imported file, so every agent that reads it gets the rules.
- If a block with the `mintask:tracking` marker already exists in a file, update it in place instead of adding a second one.
- Check for the marker in the file on disk (for example `grep -n "mintask:tracking" AGENTS.md`), not in the copy loaded into your context.
  Agents can strip HTML comments when they load instruction files, so the loaded copy may hide markers that are really there.

### 8c. Ask where to add it

Ask one question, with the `AskUserQuestion` tool when it is available:

- **This repo only (recommended for one repo)**: the full project block below goes in the repo's file.
- **Global rules plus this repo's key**: the global block goes in the global file once, and the repo's file gets only the short project line.
  Best when several repos use mintask, because the rules live in one place.
- **Skip**.

Never put a project key in a global file, because every repo would then report into that one project.

### 8d. The blocks

Replace `KEY` with the project key.
Show the user the exact text and the file path before writing.
Change nothing else in the file.

**Project block** (repo file, for "This repo only"):

```markdown
<!-- mintask:tracking -->
## Ticket tracking

This repo tracks work in mintask project KEY (mintask project: KEY).
Keep the board updated while you work, using the mintask-setup skill if you have it, or the `mt` CLI with `--json` otherwise.
- When you start a ticket, move it to in_progress with a short note on your plan.
- Add a short note at real milestones only, like a decision, a blocker or a finished part.
- When the work is ready for the user to check, move it to in_review with a note on what changed and how it was tested.
- Move a ticket to done only after the user approves it.
- Move work that gets put off to backlog with a note saying why.
- Add new work you find as a new ticket, and tell the user its id.
- If you stop mid-way, leave a note on where things stand and what comes next.
<!-- /mintask:tracking -->
```

**Global block** (global file, for "Global rules plus this repo's key"):

```markdown
<!-- mintask:tracking -->
## Ticket tracking (mintask)

When a repo's instruction file has a `mintask project: KEY` line, track work in that mintask project.
Keep the board updated while you work, using the mintask-setup skill if you have it, or the `mt` CLI with `--json` otherwise.
- When you start a ticket, move it to in_progress with a short note on your plan.
- Add a short note at real milestones only, like a decision, a blocker or a finished part.
- When the work is ready for the user to check, move it to in_review with a note on what changed and how it was tested.
- Move a ticket to done only after the user approves it.
- Move work that gets put off to backlog with a note saying why.
- Add new work you find as a new ticket, and tell the user its id.
- If you stop mid-way, leave a note on where things stand and what comes next.
Repos without that line are not tracked in mintask.
<!-- /mintask:tracking -->
```

**Project line** (repo file, with the global block):

```markdown
mintask project: KEY
```

### 8e. Confirm

After writing, tell the user which files changed.
Instructions are guidance, not a guarantee: in a long task an agent can still forget.
For Claude Code, section 9 adds a reminder that catches that.

## 9. Turn on the board reminder (Claude Code)

This skill ships a Claude Code Stop hook, `hooks/mintask-reminder.mjs`, next to this file.
When a turn changed files in a repo with a `mintask project:` line but ran no `mt` command that updates a ticket, it stops the agent once and asks it to update the board first.
It never fires twice in a row, never fires in repos without that line, and lets the agent finish if anything goes wrong.
It only sees file edits made with Claude Code's edit tools, not files changed by shell commands.

Offer it after section 8, when the user set up tracking for Claude Code.
Before you mention the reminder at all, run `grep -n "mintask-reminder" ~/.claude/settings.json`.
Never say whether it is installed without running that check in this session.
If it is installed, just tell the user it is already on, and do not offer it again.
Otherwise ask first, because it changes the user's global Claude Code settings.

1. Confirm again right before editing that it is not installed.
2. Find where this skill lives, for example `~/.claude/skills/mintask-setup`, and confirm `hooks/mintask-reminder.mjs` exists there.
3. Add this entry to the `hooks.Stop` array in `~/.claude/settings.json`, creating the array if needed and keeping every other setting and hook as it is:

   ```json
   { "hooks": [ { "type": "command", "command": "node \"$HOME/.claude/skills/mintask-setup/hooks/mintask-reminder.mjs\"" } ] }
   ```

   Use the real skill path if it is not under `~/.claude/skills`.
   Edit the file as JSON (parse, add, write back) and check it still parses afterwards.
4. Tell the user it applies to new sessions, and that `MINTASK_REMINDER=off` in the environment turns it off.
