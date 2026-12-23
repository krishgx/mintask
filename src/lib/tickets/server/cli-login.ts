import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto"

import { and, eq, exists, gt, isNull, lt, notExists, sql } from "drizzle-orm"
import { z } from "zod"

import { getDb } from "@/db"
import { apiKeys, authUsers, cliLogins, limitCounters } from "@/db/schema"
import {
  isTicketError,
  isUniqueViolation,
  safeErrorSummary,
  TicketError,
} from "@/lib/tickets/server/errors"
import {
  activeKeyCountExcept,
  generateApiKey,
  hashApiKey,
  insertApiKeyWhen,
  MAX_ACTIVE_KEYS,
  scrubbed,
} from "@/lib/tickets/server/keys"
import { clientIp, hitLimit, refundLimit } from "@/lib/tickets/server/rate-limit"
import { LIMITS } from "@/lib/tickets/validation"

/*
 * Browser login for `mt login` (RFC 8628 shape; ADR 0002, spec
 * notes/plans/cli-login-spec.md).
 *
 * `mt` starts a login and polls with its device secret; a signed-in user
 * types the login code on /device and approves or denies it. No link carries
 * the code (RFC 8628 section 5.4), so a phished link alone cannot get a login
 * approved. The API key is created only at the first poll after approval, and
 * returned only in that response; a later poll re-issues it only while it was
 * never used (a lost answer, see reissue). Issuing never revokes the key a login
 * replaces: `mt` revokes it itself once the new key works.
 * Device secrets, login codes and IPs are stored only as SHA-256 hashes.
 *
 * Interface for the /device page (all take the signed-in user's id):
 * - getCliLogin(userId, code): what the page should show for a typed code.
 * - approveCliLogin(userId, code) / denyCliLogin(userId, code): decide it.
 * Every not-found code counts toward a limit of CODE_MISS_LIMIT per user per
 * 10 minutes; past it all three return `too_many_tries`, even for a valid code.
 * Both limits use the shared counters in rate-limit.ts.
 */

export const LOGIN_LIFETIME_SECONDS = 600
export const POLL_INTERVAL_SECONDS = 5
const SLOW_DOWN_STEP_SECONDS = 5
/** slow_down never asks `mt` to wait longer than this between polls. */
export const MAX_POLL_INTERVAL_SECONDS = 60
/** Network jitter allowance: a poll this much early is not slow_down. */
const POLL_SLACK_SECONDS = 1
const START_LIMIT = 10
/** The browser and CLI tests start many logins from one address, under `next dev`. */
const DEV_START_LIMIT = 200
export const CODE_MISS_LIMIT = 10
const LIMIT_WINDOW_SECONDS = 600
/** Expired logins stay this long so a late poll still gets expired_token. */
const EXPIRED_GRACE = sql`now() - interval '10 minutes'`

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
const CODE_LENGTH = 8
const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`)
const DEVICE_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/
const API_KEY_PATTERN = /^mt_[A-Za-z0-9_-]{16,128}$/

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex")

// ---- Login codes

/** Upper-cases and strips separators; null when it cannot be a login code. */
export function normalizeLoginCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[^A-Z0-9]/g, "")
  return CODE_PATTERN.test(code) ? code : null
}

/** `ABCDEFGH` as shown to people: `ABCD-EFGH`. */
export function formatLoginCode(code: string) {
  return `${code.slice(0, 4)}-${code.slice(4)}`
}

function generateLoginCode() {
  let code = ""
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  }
  return code
}

const KEY_NAME_PREFIX = "mt on "
/** Longest machine name that fits the key name limit: 34 characters. */
export const MACHINE_NAME_MAX = LIMITS.keyName - KEY_NAME_PREFIX.length

/** The machine name cut to fit a key name, as stored at start and shown on /device. */
export function fitMachineName(machineName: string) {
  return Array.from(machineName.trim()).slice(0, MACHINE_NAME_MAX).join("").trimEnd()
}

/** `mt on <machine>`; the API keys dialog shows the created date. */
export function keyNameFor(machineName: string) {
  return `${KEY_NAME_PREFIX}${fitMachineName(machineName)}`
}

// ---- Start: POST /api/v1/cli-login

export const cliLoginStartSchema = z.object({
  machine_name: z
    .string()
    .trim()
    .min(1, "Machine name is required")
    .max(40)
    .regex(/^[^\p{C}]+$/u, "Use printable characters only"),
  replaces_key: z.string().max(200).nullish(),
})

export type CliLoginStartInput = z.infer<typeof cliLoginStartSchema>

/** A geo header value: URL-decoded, printable, at most `max` characters. */
function geoHeader(headers: Headers, name: string, max: number) {
  const raw = headers.get(name)?.trim()
  if (!raw) return null
  let value: string
  try {
    value = decodeURIComponent(raw)
  } catch {
    return null
  }
  value = value.replace(/\p{C}/gu, "").trim()
  return value ? Array.from(value).slice(0, max).join("") : null
}

/**
 * Coarse location from Vercel's geo headers. Off Vercel any client could send
 * them, so they are ignored there, as `clientIp` ignores the IP headers.
 */
export function requesterLocation(headers: Headers) {
  if (!process.env.VERCEL) return { city: null, country: null }
  const country = geoHeader(headers, "x-vercel-ip-country", 2)?.toUpperCase() ?? null
  return {
    city: geoHeader(headers, "x-vercel-ip-city", 60),
    country: country && /^[A-Z]{2}$/.test(country) ? country : null,
  }
}

/**
 * Logins one address may start per window. The higher limit needs `next dev`
 * off Vercel, the same condition as the dev bypass (dev-bypass.ts): a deployed
 * or self-hosted server always runs with NODE_ENV "production".
 */
export function startLimit() {
  return process.env.NODE_ENV === "development" && !process.env.VERCEL ? DEV_START_LIMIT : START_LIMIT
}

export async function startCliLogin(
  input: CliLoginStartInput,
  { headers, origin }: { headers: Headers; origin: string }
) {
  const db = getDb()
  const ipHash = sha256(clientIp(headers))
  const location = requesterLocation(headers)

  await db.batch([
    db.delete(cliLogins).where(lt(cliLogins.expiresAt, EXPIRED_GRACE)),
    db
      .delete(limitCounters)
      .where(
        lt(
          limitCounters.windowStart,
          sql`now() - make_interval(secs => ${LIMIT_WINDOW_SECONDS})`
        )
      ),
  ])
  const hit = await hitLimit(`login-start:${ipHash}`, startLimit(), LIMIT_WINDOW_SECONDS)
  if (!hit.allowed) {
    throw new TicketError(
      "rate_limited",
      429,
      "Too many logins started from this network. Try again in a few minutes."
    )
  }

  const replaces = input.replaces_key?.trim()
  const replacesKeyHash =
    replaces && API_KEY_PATTERN.test(replaces) ? hashApiKey(replaces) : null

  // A clash of two random codes is unlikely enough that one retry suffices.
  for (let attempt = 0; ; attempt++) {
    const deviceSecret = randomBytes(32).toString("base64url")
    const code = generateLoginCode()
    try {
      await db.insert(cliLogins).values({
        deviceSecretHash: sha256(deviceSecret),
        loginCodeHash: sha256(code),
        machineName: fitMachineName(input.machine_name),
        replacesKeyHash,
        ipHash,
        locationCity: location.city,
        locationCountry: location.country,
        pollInterval: POLL_INTERVAL_SECONDS,
        expiresAt: sql`now() + make_interval(secs => ${LOGIN_LIFETIME_SECONDS})`,
      })
    } catch (error) {
      if (attempt < 1 && isUniqueViolation(error)) continue
      throw scrubbed("Login start failed", error)
    }
    return {
      device_secret: deviceSecret,
      login_code: formatLoginCode(code),
      verification_url: `${origin}/device`,
      expires_in: LOGIN_LIFETIME_SECONDS,
      interval: POLL_INTERVAL_SECONDS,
    }
  }
}

// ---- Poll: POST /api/v1/cli-login/token

export type PollErrorCode =
  | "authorization_pending"
  | "slow_down"
  | "access_denied"
  | "expired_token"
  | "invalid_grant"

/** An RFC 8628 polling error; always HTTP 400. */
export class CliLoginPollError extends Error {
  constructor(
    readonly code: PollErrorCode,
    message: string,
    readonly interval?: number
  ) {
    super(message)
    this.name = "CliLoginPollError"
  }
}

export const cliLoginPollSchema = z.object({ device_secret: z.string().max(200) })

const invalidGrant = () =>
  new CliLoginPollError("invalid_grant", "Unknown or already used login. Run mt login again.")
const expiredToken = () =>
  new CliLoginPollError("expired_token", "The login expired. Run mt login again.")

export async function pollCliLogin(deviceSecret: string) {
  if (!DEVICE_SECRET_PATTERN.test(deviceSecret)) throw invalidGrant()
  const db = getDb()
  const secretHash = sha256(deviceSecret)

  const [row] = await db
    .select({
      id: cliLogins.id,
      status: cliLogins.status,
      userId: cliLogins.userId,
      machineName: cliLogins.machineName,
      replacesKeyHash: cliLogins.replacesKeyHash,
      apiKeyId: cliLogins.apiKeyId,
      reissueCount: cliLogins.reissueCount,
      pollInterval: cliLogins.pollInterval,
      expired: sql<boolean>`${cliLogins.expiresAt} <= now()`,
      early: sql<boolean>`coalesce(${cliLogins.lastPolledAt} > now() - make_interval(secs => ${cliLogins.pollInterval} - ${POLL_SLACK_SECONDS}), false)`,
    })
    .from(cliLogins)
    .where(eq(cliLogins.deviceSecretHash, secretHash))
    .limit(1)
    .catch((error) => {
      throw scrubbed("Login poll failed", error)
    })

  if (!row) throw invalidGrant()
  if (row.status === "issued") return reissue(row)
  if (row.expired) throw expiredToken()

  if (row.early) {
    const interval = Math.min(row.pollInterval + SLOW_DOWN_STEP_SECONDS, MAX_POLL_INTERVAL_SECONDS)
    await db
      .update(cliLogins)
      .set({ pollInterval: interval, lastPolledAt: sql`now()` })
      .where(eq(cliLogins.id, row.id))
    throw new CliLoginPollError(
      "slow_down",
      `Polling too fast. Wait ${interval} seconds between polls.`,
      interval
    )
  }
  await db
    .update(cliLogins)
    .set({ lastPolledAt: sql`now()` })
    .where(eq(cliLogins.id, row.id))

  if (row.status === "pending") {
    throw new CliLoginPollError(
      "authorization_pending",
      "Waiting for the login to be approved in the browser."
    )
  }
  if (row.status === "denied" || !row.userId) {
    throw new CliLoginPollError("access_denied", "The login was denied.")
  }
  return issue({ ...row, userId: row.userId })
}

/**
 * Creates the key for an approved login and marks the login issued, in one
 * transaction. The key it replaces stays active (counted as gone for the
 * cap); `mt` revokes it after checking the new key works.
 * The login's `api_key_id` doubles as a claim: only the poll whose key id
 * was written creates a key, so concurrent polls never issue twice.
 */
async function issue(login: {
  id: string
  userId: string
  machineName: string
  replacesKeyHash: string | null
}) {
  const db = getDb()
  const { key, prefix, hash } = generateApiKey()
  const keyId = randomUUID()
  const name = keyNameFor(login.machineName)
  const claimed = sql`exists (select 1 from ${cliLogins} where ${cliLogins.id} = ${login.id} and ${cliLogins.apiKeyId} = ${keyId}::uuid)`

  let won: boolean
  let user: { name: string; email: string } | undefined
  let replacesOwnKey = false
  try {
    const claim = db
      .update(cliLogins)
      .set({ status: "issued", apiKeyId: keyId })
      .where(
        and(
          eq(cliLogins.id, login.id),
          eq(cliLogins.status, "approved"),
          eq(cliLogins.userId, login.userId),
          gt(cliLogins.expiresAt, sql`now()`),
          sql`${activeKeyCountExcept(login.userId, login.replacesKeyHash)} < ${MAX_ACTIVE_KEYS}`
        )
      )
      .returning({ id: cliLogins.id })
    const insert = insertApiKeyWhen(
      { id: keyId, userId: login.userId, name, prefix, hash },
      claimed
    )
    const [claimedRows, , people, owned] = await db.batch([
      claim,
      insert,
      ...issuedKeyContext(login.userId, login.replacesKeyHash),
    ])
    won = claimedRows.length > 0
    user = people[0]
    replacesOwnKey = owned.length > 0
  } catch (error) {
    throw scrubbed("Login issue failed", error)
  }

  if (!won) {
    // Another poll issued it, it expired, or the user hit the key cap
    // since approving. Only the last leaves the login approved.
    const [now] = await db
      .select({
        status: cliLogins.status,
        expired: sql<boolean>`${cliLogins.expiresAt} <= now()`,
      })
      .from(cliLogins)
      .where(eq(cliLogins.id, login.id))
    if (!now || now.status === "issued") throw invalidGrant()
    if (now.expired) throw expiredToken()
    await db
      .update(cliLogins)
      .set({ status: "denied" })
      .where(and(eq(cliLogins.id, login.id), eq(cliLogins.status, "approved")))
    throw new CliLoginPollError(
      "access_denied",
      `You have ${MAX_ACTIVE_KEYS} active keys. Revoke one in mintask, then run mt login again.`
    )
  }

  return issuedKey(key, name, user, replacesOwnKey)
}

/** How many times one login may re-issue its key. */
const MAX_REISSUES = 3

/**
 * Re-issues the key of an issued login whose answer `mt` lost (a network
 * error after the server created the key): while the login has not expired,
 * its key is active and was never used, and it was re-issued fewer than
 * MAX_REISSUES times. One transaction revokes the old key and creates a new
 * one with the same name, so the key cap never blocks it.
 * The claim moves the login's `api_key_id` to the new key only while the
 * re-issue count and key id are unchanged, so of parallel polls only one
 * re-issues. The old key is revoked only while still unused, and the new key
 * created only once the old one is gone, so a key in use is never swapped.
 */
async function reissue(login: {
  id: string
  userId: string | null
  machineName: string
  replacesKeyHash: string | null
  apiKeyId: string | null
  reissueCount: number
  expired: boolean
}) {
  const { userId, apiKeyId: oldKeyId } = login
  if (login.expired || !userId || !oldKeyId || login.reissueCount >= MAX_REISSUES) {
    throw invalidGrant()
  }

  const db = getDb()
  const { key, prefix, hash } = generateApiKey()
  const keyId = randomUUID()
  const name = keyNameFor(login.machineName)
  const claimed = sql`exists (select 1 from ${cliLogins} where ${cliLogins.id} = ${login.id} and ${cliLogins.apiKeyId} = ${keyId}::uuid)`
  const oldKey = and(eq(apiKeys.id, oldKeyId), eq(apiKeys.userId, userId), isNull(apiKeys.revokedAt))
  const oldKeyUnused = and(oldKey, isNull(apiKeys.lastUsedAt))

  let won: boolean
  let user: { name: string; email: string } | undefined
  let replacesOwnKey = false
  try {
    const claim = db
      .update(cliLogins)
      .set({ apiKeyId: keyId, reissueCount: sql`${cliLogins.reissueCount} + 1` })
      .where(
        and(
          eq(cliLogins.id, login.id),
          eq(cliLogins.status, "issued"),
          eq(cliLogins.userId, userId),
          eq(cliLogins.apiKeyId, oldKeyId),
          eq(cliLogins.reissueCount, login.reissueCount),
          gt(cliLogins.expiresAt, sql`now()`),
          exists(db.select({ id: apiKeys.id }).from(apiKeys).where(oldKeyUnused))
        )
      )
    const revoke = db
      .update(apiKeys)
      .set({ revokedAt: sql`now()` })
      .where(and(oldKeyUnused, claimed))
    const insert = insertApiKeyWhen(
      { id: keyId, userId, name, prefix, hash },
      sql`${claimed} and ${notExists(db.select({ id: apiKeys.id }).from(apiKeys).where(oldKey))}`
    ).returning({ id: apiKeys.id })
    const [, , inserted, people, owned] = await db.batch([
      claim,
      revoke,
      insert,
      ...issuedKeyContext(userId, login.replacesKeyHash),
    ])
    won = inserted.length > 0
    user = people[0]
    replacesOwnKey = owned.length > 0
  } catch (error) {
    throw scrubbed("Login re-issue failed", error)
  }

  if (!won) throw invalidGrant()
  return issuedKey(key, name, user, replacesOwnKey)
}

/**
 * The queries an issued key's answer needs: the person's name and email,
 * and whether the key `mt` sent is an active key of this same user (only
 * then may `mt` revoke it, matching the "This replaces your key" line).
 */
function issuedKeyContext(userId: string, replacesKeyHash: string | null) {
  const db = getDb()
  const person = db
    .select({ name: authUsers.name, email: authUsers.email })
    .from(authUsers)
    .where(eq(authUsers.id, userId))
    .limit(1)
  const own = db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(
      and(
        eq(apiKeys.hash, replacesKeyHash ?? ""),
        eq(apiKeys.userId, userId),
        isNull(apiKeys.revokedAt)
      )
    )
    .limit(1)
  return [person, own] as const
}

function issuedKey(
  key: string,
  name: string,
  user: { name: string; email: string } | undefined,
  replacesOwnKey: boolean
) {
  return {
    api_key: key,
    key_name: name,
    user: { name: user?.name ?? null, email: user?.email ?? null },
    /** True only when the key `mt` sent belongs to this user; `mt` revokes it only then. */
    replaces_key: replacesOwnKey,
  }
}

// ---- Approval: the /device page

export type CliLoginView =
  | {
      state: "pending"
      /** `ABCD-EFGH`. */
      loginCode: string
      machineName: string
      /** Whole seconds since `mt` started the login (database clock). */
      startedSecondsAgo: number
      /** "Berlin, DE" or "DE" from Vercel's geo headers; null when unknown. */
      location: string | null
      /** Name of the key this login replaces: an active key of this user. */
      replacesKeyName: string | null
      /** Approve will be refused with `key_limit`. */
      atKeyCap: boolean
    }
  /** Decided by this user already. */
  | { state: "approved" }
  | { state: "denied" }
  /** Issued, or decided by someone else. */
  | { state: "used" }
  | { state: "expired" }
  | { state: "not_found" }
  /** Too many wrong codes from this user lately. */
  | { state: "too_many_tries" }

export type CliLoginDecision =
  | Exclude<CliLoginView, { state: "pending" }>
  /** At the key cap: revoke a key first. Nothing was changed. */
  | { state: "key_limit" }

type FoundLogin = {
  id: string
  code: string
  status: "pending" | "approved" | "denied" | "issued"
  userId: string | null
  machineName: string
  replacesKeyHash: string | null
  locationCity: string | null
  locationCountry: string | null
  startedSecondsAgo: number
  expired: boolean
}

/**
 * Finds a login by code, enforcing and feeding the wrong-code limit: each try
 * is charged before the lookup and refunded when the code is found, so only
 * misses count and tries past the limit are refused without a lookup. Input
 * that cannot be a code is never charged.
 */
async function findByCode(
  userId: string,
  input: string
): Promise<FoundLogin | { state: "not_found" | "too_many_tries" }> {
  const code = normalizeLoginCode(input)
  if (!code) return { state: "not_found" }
  const db = getDb()
  const limitKey = `code-miss:${userId}`
  const charged = await hitLimit(limitKey, CODE_MISS_LIMIT, LIMIT_WINDOW_SECONDS).catch(
    (error) => {
      throw scrubbed("Login lookup failed", error)
    }
  )
  if (!charged.allowed) return { state: "too_many_tries" }

  const rows = await db
    .select({
      id: cliLogins.id,
      status: cliLogins.status,
      userId: cliLogins.userId,
      machineName: cliLogins.machineName,
      replacesKeyHash: cliLogins.replacesKeyHash,
      locationCity: cliLogins.locationCity,
      locationCountry: cliLogins.locationCountry,
      startedSecondsAgo: sql<number>`greatest(0, floor(extract(epoch from now() - ${cliLogins.createdAt})))::int`,
      expired: sql<boolean>`${cliLogins.expiresAt} <= now()`,
    })
    .from(cliLogins)
    .where(eq(cliLogins.loginCodeHash, sha256(code)))
    .limit(1)
    .catch((error) => {
      throw scrubbed("Login lookup failed", error)
    })
  const row = rows[0]
  if (!row) return { state: "not_found" }
  await refundLimit(limitKey, charged.windowStart).catch((error) => {
    throw scrubbed("Login lookup failed", error)
  })
  return { ...row, code }
}

/** The page state for a login that is no longer waiting for a decision. */
function decidedView(
  userId: string,
  login: FoundLogin
): Exclude<CliLoginView, { state: "pending" }> | null {
  if (login.status === "issued") return { state: "used" }
  if (login.status !== "pending" && login.userId !== userId) return { state: "used" }
  if (login.expired) return { state: "expired" }
  if (login.status === "approved") return { state: "approved" }
  if (login.status === "denied") return { state: "denied" }
  return null
}

/** What /device shows for `code` to the signed-in user `userId`. */
export async function getCliLogin(userId: string, code: string): Promise<CliLoginView> {
  const login = await findByCode(userId, code)
  if ("state" in login) return login
  const decided = decidedView(userId, login)
  if (decided) return decided

  const db = getDb()
  const [replaced, [counted]] = await db
    .batch([
      db
        .select({ name: apiKeys.name })
        .from(apiKeys)
        .where(
          sql`${apiKeys.hash} = ${login.replacesKeyHash ?? ""} and ${apiKeys.userId} = ${userId} and ${apiKeys.revokedAt} is null`
        )
        .limit(1),
      db.select({ active: activeKeyCountExcept(userId, login.replacesKeyHash) }).from(sql`(select 1) as one`),
    ])
    .catch((error) => {
      throw scrubbed("Login lookup failed", error)
    })
  return {
    state: "pending",
    loginCode: formatLoginCode(login.code),
    machineName: login.machineName,
    startedSecondsAgo: Number(login.startedSecondsAgo),
    location:
      [login.locationCity, login.locationCountry].filter(Boolean).join(", ") || null,
    replacesKeyName: replaced[0]?.name ?? null,
    atKeyCap: (counted?.active ?? 0) >= MAX_ACTIVE_KEYS,
  }
}

async function decide(
  userId: string,
  code: string,
  status: "approved" | "denied"
): Promise<CliLoginDecision> {
  const login = await findByCode(userId, code)
  if ("state" in login) return login
  const decided = decidedView(userId, login)
  if (decided) return decided

  const db = getDb()
  const capOk = sql`${activeKeyCountExcept(userId, login.replacesKeyHash)} < ${MAX_ACTIVE_KEYS}`
  const rows = await db
    .update(cliLogins)
    .set({ status, userId })
    .where(
      and(
        eq(cliLogins.id, login.id),
        eq(cliLogins.status, "pending"),
        gt(cliLogins.expiresAt, sql`now()`),
        status === "approved" ? capOk : undefined
      )
    )
    .returning({ id: cliLogins.id })
    .catch((error) => {
      throw scrubbed("Login decision failed", error)
    })
  if (rows.length > 0) return { state: status }

  // Not changed: at the key cap, or it changed since the lookup.
  const again = await findByCode(userId, code)
  if ("state" in again) return again
  return decidedView(userId, again) ?? { state: "key_limit" }
}

/** Approves the login for `userId`; the key is created at `mt`'s next poll. */
export function approveCliLogin(userId: string, code: string) {
  return decide(userId, code, "approved")
}

/** Denies the login; `mt` gets access_denied. */
export function denyCliLogin(userId: string, code: string) {
  return decide(userId, code, "denied")
}

// ---- Route plumbing shared by the two cli-login routes

const NO_STORE = { "cache-control": "no-store" }

function errorJson(status: number, error: Record<string, unknown>) {
  return Response.json({ error }, { status, headers: NO_STORE })
}

/**
 * Runs a cli-login route (no API key) and maps errors: RFC 8628 polling
 * errors are 400 `{ error: { code, message, interval? } }`, `TicketError`s
 * keep their status, anything else is a logged, generic 500.
 */
export async function cliLoginResponse(
  route: string,
  run: () => Promise<unknown>
): Promise<Response> {
  try {
    return Response.json(await run(), { headers: NO_STORE })
  } catch (error) {
    if (error instanceof CliLoginPollError) {
      return errorJson(400, {
        code: error.code,
        message: error.message,
        ...(error.interval ? { interval: error.interval } : {}),
      })
    }
    if (isTicketError(error)) {
      return errorJson(error.status, { code: error.code, message: error.message })
    }
    console.error(`[api/v1] POST ${route} failed: ${safeErrorSummary(error)}`)
    return errorJson(500, { code: "internal", message: "Something went wrong" })
  }
}
