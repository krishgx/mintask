<div align="center">

<img src="docs/assets/logo.png" alt="mintask logo" width="96" height="96">

# mintask

### A minimal task tracker for getting things done.

**Plan each day in its own workspace. Track projects on a tickets board. No dashboards, no noise.**

[![MIT license](https://img.shields.io/badge/license-MIT-22c55e?style=flat-square)](LICENSE)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-000000?style=flat-square&logo=nextdotjs)](https://nextjs.org)
[![Better Auth](https://img.shields.io/badge/auth-Better%20Auth-111827?style=flat-square)](https://www.better-auth.com)
[![Neon Postgres](https://img.shields.io/badge/database-Neon%20Postgres-00e599?style=flat-square&logo=postgresql&logoColor=white)](https://neon.tech)
[![GitHub stars](https://img.shields.io/github/stars/krishgx/mintask?style=flat-square&logo=github)](https://github.com/krishgx/mintask/stargazers)

[Quick start](#quick-start) · [Showcase](#showcase) · [How it works](#how-it-works) · [Self-hosting](#configuration) · [FAQ](#faq)

</div>

<br />

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/home-dark.png">
    <img src="docs/assets/home-light.png" alt="The mintask day view: progress ring, steps, a six-week heatmap, today's tasks with sub-tasks, a calendar and an ideas list" width="1200">
  </picture>
</p>

---

mintask keeps one workspace per day.
Add tasks, break them into steps, and watch the day's progress fill up.
Ideas you jot down with `⌘I` wait in their own list until you need them.

For bigger work, the Tickets board tracks projects with priorities, due dates and milestones.
You and your AI coding agents can work on the same tickets from the terminal with `mt`.

mintask is open source under the MIT License.
Run your own copy on Vercel and Neon in a few minutes, with all your data and logins in your own database.

## Features

- **Day workspaces**: one workspace per day on a calendar, with tasks, nested steps and a progress ring.
- **History at a glance**: a six-week heatmap, streaks, and unfinished tasks you can carry over to today.
- **Ideas**: quick notes with `⌘I`, with labels, kept apart from your tasks.
- **Tickets board**: projects with Board, List and Table views, priorities, due dates, milestones, filters and search.
- **Built for agents**: the `mt` command-line tool, a small HTTP API and Claude Code skills that turn plans into tickets and keep them updated, with API keys you manage in the app.
- **Your own login**: email and password with optional Google, stored in your own Postgres. Sign-ups can be closed.
- **Everywhere**: light and dark themes, a phone layout, a macOS app and an iPhone home-screen app.

## Showcase

<table>
<tr>
<td width="50%" valign="top">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/tickets-board-dark.png">
    <img src="docs/assets/tickets-board-light.png" alt="Tickets board with five status columns" width="100%">
  </picture>
  <h3>Tickets board</h3>
  <p>Five status columns with drag and drop.
  Cards show priority, due date, milestone, notes and sub-ticket progress.</p>
</td>
<td width="50%" valign="top">
  <img src="docs/assets/tickets-table-light.png" alt="Tickets table view with sortable columns" width="100%">
  <h3>List and Table views</h3>
  <p>The same tickets as a dense list or a sortable table.
  Filters, search and sorting live in the URL, so every view is shareable.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
  <img src="docs/assets/ticket-detail-light.png" alt="Ticket detail panel with notes and due date" width="100%">
  <h3>Ticket details</h3>
  <p>Edit status, priority, due date and parent in a side panel.
  Notes from you and your agents stay on the ticket.</p>
</td>
<td width="50%" valign="top">
  <img src="docs/assets/sign-in-light.png" alt="mintask sign-in page" width="100%">
  <h3>Your own sign-in</h3>
  <p>Email and password, optional Google, and optional email verification.
  Close sign-ups for a personal server.</p>
</td>
</tr>
</table>

<table>
<tr>
<td width="50%" align="center" valign="top">
  <img src="docs/assets/phone-home-light.png" alt="mintask day view on a phone" width="300">
  <h3>Your day on the phone</h3>
  <p>A layout made for small screens, with the week at the top and today's tasks below.</p>
</td>
<td width="50%" align="center" valign="top">
  <img src="docs/assets/phone-tickets-light.png" alt="mintask tickets board on a phone" width="300">
  <h3>Tickets on the phone</h3>
  <p>Swipe through the status lanes.
  Add mintask to your iPhone home screen like an app.</p>
</td>
</tr>
</table>

### Tickets in the terminal

Give an agent an API key and it can read, create, move and note tickets with `mt`.

```text
$ mt list --project WEB --mine-open
$ mt move WEB-2 in_review
$ mt note WEB-2 "Pricing copy is in, ready for review."
2026-12-04 10:31  claude-dev  Pricing copy is in, ready for review.
```

## How it works

```mermaid
flowchart LR
  subgraph Clients
    Web[Browser]
    Mac[macOS app]
    Phone[iPhone home-screen app]
    CLI[mt CLI and AI agents]
  end
  subgraph App[mintask on Next.js]
    UI[Pages and server actions]
    Auth[Better Auth]
    API[Tickets API v1]
  end
  DB[(Neon Postgres)]
  Mail[Resend, optional]

  Web --> UI
  Mac --> UI
  Phone --> UI
  CLI -- API key --> API
  UI --> Auth
  UI --> DB
  Auth --> DB
  API --> DB
  Auth -. emails .-> Mail
```

- The web app, the macOS app and the iPhone app all use the same Next.js server.
- Sign-in runs inside the app with Better Auth, and every login, session and task lives in your Neon database.
- `mt` and AI agents use the Tickets API with API keys, so they never need your password.
- Email through Resend is optional.

## Quick start

You need Node.js 20 or newer and a free [Neon](https://neon.tech) database.

```bash
git clone https://github.com/krishgx/mintask.git
cd mintask
npm install
cp .env.example .env.local
```

Fill in `.env.local` (see [Configuration](#configuration)), then create the tables and start the app:

```bash
npm run db:migrate
npm run dev
```

Open [http://localhost:3002](http://localhost:3002), create an account, and press `n` for your first task.

### Upgrading

After pulling a new version, run `npm run db:migrate` to bring the database up to date.
It only applies the changes your database does not have yet.

If your database was created with the old `npm run db:push`, run `npm run db:baseline` once first, so `db:migrate` knows the tables already exist.
It checks the tables, prints the database host and writes nothing until you re-run it as `npm run db:baseline -- --confirm-host=<that host>`.
If it lists missing items, your database is older than the baseline.
Catch it up once with `npx dotenv -e .env.local -- drizzle-kit push`, and if it asks whether to truncate a table, always choose "No, add the constraint without truncating the table".
Then run `npm run db:baseline` again.

## Configuration

All settings are environment variables.
`.env.example` lists them with short comments.

| Variable | Required | What it does |
|---|---|---|
| `DATABASE_URL` | Yes | Neon Postgres connection string. |
| `BETTER_AUTH_SECRET` | Yes | Random secret that signs sessions. Generate one with `openssl rand -base64 32`. |
| `BETTER_AUTH_URL` | Yes, outside local dev | Public address of your server, for example `https://mintask.example.com`. |
| `SIGNUP_ENABLED` | No | Set to `false` to stop new accounts, including through Google. Open when unset. Any value other than `true` or `false` also closes sign-up. |
| `RESEND_API_KEY`, `EMAIL_FROM` | No | Set both to turn on email verification and password reset. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | No | Turn on "Continue with Google". |
| `MINTASK_LIVE_UPDATES` | No | How open boards pick up changes by default: `stream` (live, under a second) or `poll` (every 5 seconds). Defaults to `poll` on Vercel and `stream` everywhere else. Each browser can override it in the Tickets menu under "Live updates". See [Live updates](#live-updates). |

### First account and passwords

To create the first account, or to set anyone's password without email, run:

```bash
npx dotenv -e .env.local -- node scripts/set-password.mjs --email you@example.com --name "Your Name"
```

It prints the database host and what it will do.
Re-run it with `--confirm-host=<that host>` to write, then type the new password twice.
The password is never shown or logged.
Setting a password signs that account out everywhere within 5 minutes.

A good setup for a personal server is `SIGNUP_ENABLED=false` plus one account made with this command.

### Deploying to Vercel

1. Import the repository in [Vercel](https://vercel.com).
2. Add the environment variables above, with `BETTER_AUTH_URL` set to your site address.
3. Create the tables with `npm run db:migrate`, with `.env.local` pointing at the production database.
   Run it again after each update, before or right after deploying.
4. Deploy, then create your account with `scripts/set-password.mjs`.

mintask also runs anywhere else Next.js runs.
Behind your own reverse proxy, make the proxy overwrite the `X-Forwarded-For` header with the real client address, because sign-in rate limits count requests per client IP.

### Live updates

Open boards pick up changes from the web app and from `mt` without a reload.
In `stream` mode the server keeps a connection open to each visible board and signals a change in under a second.
In `poll` mode the board checks every 5 seconds while it is visible.
Either way, a hidden tab stops checking and catches up when you return.

On Vercel, an open stream holds function memory for as long as the tab is visible.
On the Hobby plan, one board open most of the day can pass the included memory, and Vercel then pauses the whole site.
That is why `poll` is the default on Vercel.
On Vercel Pro, set `MINTASK_LIVE_UPDATES=stream` to make live streaming the default.
Behind your own reverse proxy, turn off response buffering for `/api/live` so changes are not held back.

### Tickets CLI and API

- [`docs/mt-cli.md`](docs/mt-cli.md): install and use `mt`.
- [`docs/tickets-api.md`](docs/tickets-api.md): the HTTP API, for scripts and AI agents.

Create an API key from the menu in the Tickets page header, then run `mt login --url <your server>`.

### AI agent workflow

Two Claude Code skills turn mintask into a live board for your coding agents.
You plan, the agent turns the plan into tickets, and then keeps them moving as it works.

- [`mintask-setup`](skills/mintask-setup/SKILL.md) connects an agent to mintask and keeps the board updated: it moves a ticket to in progress when work starts, to in review with a summary when it is ready for you, and to done only after you approve.
  It also moves put-off work to backlog and files new work it finds as tickets.
- [`make-tickets`](skills/make-tickets/SKILL.md) turns a plan into tickets: one milestone with small end-to-end tasks under it, each with clear "done when" checks.
  It asks for a deadline and shows you a preview before anything is created.
  It builds on Matt Pocock's [`to-tickets`](https://github.com/mattpocock/skills) skill (MIT licence, credited in [`LICENSE-to-tickets`](skills/make-tickets/LICENSE-to-tickets)).

**Set up once.**
From the mintask repo, install `mt`, log in with an API key from the Tickets page header menu, and link both skills:

```sh
npm link
mt login --url <your server>
mkdir -p ~/.claude/skills
ln -s "$PWD/skills/mintask-setup" ~/.claude/skills/mintask-setup
ln -s "$PWD/skills/make-tickets" ~/.claude/skills/make-tickets
```

**Set up each repo.**
Open Claude Code in the repo you want to track and run `/mintask-setup`.
It checks the connection, picks or creates a project, and offers to add the tracking rules with a line like `mintask project: WEB` to the repo's `CLAUDE.md`, `AGENTS.md` or `GEMINI.md`.
That line is what makes a repo tracked: every later session there keeps the board updated without being asked.
Repos without it are never touched.

**Turn on the reminder (optional).**
`/mintask-setup` also offers to install a small Claude Code hook.
When an agent changed files in a tracked repo and is about to finish without updating any ticket, the hook stops it once and asks it to update the board.
It never fires twice in a row, and `MINTASK_REMINDER=off` turns it off.

**Use it.**

- `/make-tickets plans/search.md` turns a plan file into a milestone on your board.
- "Work on WEB-4" or "pick up the next ticket" starts work, and you can watch the ticket move.
- "Approved" moves a ticket in review to done.

The skills let Claude read and update tickets without asking each time.
Deleting tickets or projects, importing plans and changing your settings still ask you first.

### macOS app (Tauri)

The Mac app is a thin window around a running mintask server.
Set `build.devUrl` and `build.frontendDist` in `src-tauri/tauri.conf.json` to your server's address, then:

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y   # Rust, once
npx tauri icon src-tauri/icons/icon.png                                   # app icons
npm run tauri:dev                                                         # run it
npm run tauri:build                                                       # build .app and .dmg
```

The build lands in `src-tauri/target/release/bundle/`.
To share it, join the [Apple Developer Program](https://developer.apple.com/programs/) and notarize the app.

### iPhone

Open your mintask address in **Safari**, tap Share, then **Add to Home Screen**.
Sign in inside the home-screen app, because it keeps its own session.

## FAQ

<details>
<summary><strong>Do I need an email service?</strong></summary>

No.
Without Resend, new accounts skip email verification and "Forgot password" is hidden.
Use `scripts/set-password.mjs` to set or reset passwords.
Under `npm run dev`, verification and reset links print to the terminal instead.

</details>

<details>
<summary><strong>Can I keep my server private?</strong></summary>

Yes.
Set `SIGNUP_ENABLED=false` and create your account with `scripts/set-password.mjs`.
Nobody can sign up, by email or by Google.

</details>

<details>
<summary><strong>Does it work with any Postgres?</strong></summary>

Not yet.
mintask uses Neon's serverless driver, so the database has to be on Neon.
Neon's free plan is enough for personal use.

</details>

<details>
<summary><strong>Why does the macOS app not offer Google sign-in?</strong></summary>

Google blocks its sign-in page inside embedded app windows.
The Mac app uses email and password instead, and the same account works everywhere.

</details>

<details>
<summary><strong>How do AI agents use mintask?</strong></summary>

Create an API key in the app and give it to the agent.
The agent uses `mt` or the HTTP API to list tickets, create them, move them and add notes.
For Claude Code, install the two skills from [AI agent workflow](#ai-agent-workflow), so it turns plans into tickets and keeps them updated as it works.
Each key can be revoked at any time.

</details>

## Development

| Command | What it does |
|---|---|
| `npm run dev` | Start the dev server. |
| `npm run lint` | Run ESLint, and check that no migration drops or renames a table or column unannounced. |
| `npm run typecheck` | Generate Next.js route types, then type-check the whole app. |
| `npm test` | Run unit and API tests. |
| `npm run test:cli` | Run the `mt` tests against a running dev server (`http://localhost:3002`, or set `MT_TEST_SERVER`). |
| `npm run test:e2e` | Run the browser tests (Playwright); starts a dev server when none is running. |
| `npm run db:generate -- --name <what>` | Write a new migration from changes in `src/db/schema.ts`. |
| `npm run db:migrate:dev` | Apply new migrations to the development database. |
| `npm run db:migrate` | Apply new migrations to the database in `.env.local`. |

The test scripts and `npm run db:migrate:dev` read `.env.development.local`, so tests can use a separate Neon branch.
Never point it at production.

### Database changes

1. Edit `src/db/schema.ts`.
2. Run `npm run db:generate -- --name <what changed>` to write a migration into `drizzle/`.
3. Read the generated SQL, then commit it together with the schema change.
   Drop or rename a table or column only in a later release than the code that stops using it, with a `-- contract: <why it is safe>` comment above the statement; `npm run lint` checks for the comment.
4. Run `npm run db:migrate:dev` to apply it to your development database.

A development database created with the old `db:push` needs a one-time `npx dotenv -e .env.development.local -- node scripts/db-baseline.mjs` first.

In local development only, `DEV_AUTH_USER_ID` in `.env.development.local` skips sign-in and acts as that user.
It never works on Vercel or in a production build.

## Contributing

Issues and pull requests are welcome.
Please run `npm run lint`, `npx tsc --noEmit` and `npm test` before opening a pull request.

## License

mintask is released under the [MIT License](LICENSE).
