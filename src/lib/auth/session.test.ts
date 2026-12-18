import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// `server-only` throws outside a React Server environment; stub the marker.
vi.mock("server-only", () => ({}))

// The request's headers; a test sets a cookie here to send a session token.
let requestHeaders = new Headers()

vi.mock("next/headers", () => ({
  headers: async () => requestHeaders,
}))

class RedirectError extends Error {}

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new RedirectError(url)
  },
}))

// What Better Auth's getSession answers: a session, or null when the cookie
// is missing, invalid, expired or revoked.
const getSessionMock = vi.fn()

vi.mock("@/lib/auth/server", () => ({
  getAuth: () => ({ api: { getSession: getSessionMock } }),
  googleEnabled: false,
}))

const {
  requirePageUserId,
  requireReadUserId,
  requireUserId,
  UnauthorizedError,
} = await import("@/lib/auth/session")

// Each helper with what it does when nobody is signed in, and whether it asks
// Better Auth to skip the session cookie cache.
const helpers = [
  {
    name: "requireUserId",
    resolve: () => requireUserId(),
    denied: new UnauthorizedError(),
    skipsCookieCache: true,
  },
  {
    name: "requireReadUserId",
    resolve: () => requireReadUserId(),
    denied: new UnauthorizedError(),
    skipsCookieCache: false,
  },
  {
    name: "requirePageUserId",
    resolve: () => requirePageUserId("/projects"),
    denied: new RedirectError("/sign-in?redirect=%2Fprojects"),
    skipsCookieCache: false,
  },
]

function stubEnv(env: { DEV_AUTH_USER_ID?: string; NODE_ENV: string }) {
  vi.stubEnv("DEV_AUTH_USER_ID", env.DEV_AUTH_USER_ID)
  vi.stubEnv("NODE_ENV", env.NODE_ENV)
  vi.stubEnv("VERCEL", undefined)
}

describe.each(helpers)("$name", ({ resolve, denied, skipsCookieCache }) => {
  beforeEach(() => {
    requestHeaders = new Headers()
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.spyOn(console, "error").mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    getSessionMock.mockReset()
  })

  it("uses a valid session's user even when the dev bypass is on", async () => {
    stubEnv({ DEV_AUTH_USER_ID: "dev_user", NODE_ENV: "development" })
    getSessionMock.mockResolvedValue({ user: { id: "session_user" } })
    await expect(resolve()).resolves.toBe("session_user")
  })

  it("falls back to the dev bypass without a session", async () => {
    stubEnv({ DEV_AUTH_USER_ID: "dev_user", NODE_ENV: "development" })
    getSessionMock.mockResolvedValue(null)
    await expect(resolve()).resolves.toBe("dev_user")
  })

  it("falls back to the dev bypass when the session is invalid", async () => {
    stubEnv({ DEV_AUTH_USER_ID: "dev_user", NODE_ENV: "development" })
    requestHeaders = new Headers({
      cookie: "better-auth.session_token=revoked.signature",
    })
    getSessionMock.mockResolvedValue(null)
    await expect(resolve()).resolves.toBe("dev_user")
  })

  it("denies access without a session when the bypass is off", async () => {
    stubEnv({ NODE_ENV: "development" })
    getSessionMock.mockResolvedValue(null)
    await expect(resolve()).rejects.toThrow(denied)
  })

  it("never uses the dev bypass in production", async () => {
    stubEnv({ DEV_AUTH_USER_ID: "dev_user", NODE_ENV: "production" })
    getSessionMock.mockResolvedValue(null)
    await expect(resolve()).rejects.toThrow(denied)
  })

  it("lets a session lookup error through instead of using the bypass", async () => {
    stubEnv({ DEV_AUTH_USER_ID: "dev_user", NODE_ENV: "development" })
    getSessionMock.mockRejectedValue(new Error("database unavailable"))
    await expect(resolve()).rejects.toThrow("database unavailable")
  })

  it("keeps its session cookie cache choice", async () => {
    stubEnv({ NODE_ENV: "development" })
    getSessionMock.mockResolvedValue({ user: { id: "session_user" } })
    await resolve()
    const [options] = getSessionMock.mock.calls[0]
    expect(options.headers).toBe(requestHeaders)
    expect(options.query?.disableCookieCache === true).toBe(skipsCookieCache)
    expect(options.query?.disableRefresh === true).toBe(skipsCookieCache)
  })
})
