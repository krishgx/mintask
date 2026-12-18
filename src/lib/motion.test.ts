import { afterEach, describe, expect, it, vi } from "vitest"

import {
  ghostExit,
  installInputModality,
  isKeyboardIntent,
  isRecentKeyboardIntent,
  markKeyboardCause,
  prefersReducedMotion,
  viewTransition,
} from "./motion"

describe("ghostExit keyboard intent", () => {
  /** A document whose last input was the keyboard; returns its keydown listener. */
  function keyboardDocument() {
    const listeners = new Map<string, (event: { key: string }) => void>()
    vi.stubGlobal("document", {
      documentElement: { dataset: { mtInput: "keyboard" } },
      addEventListener: (type: string, listener: (event: { key: string }) => void) => listeners.set(type, listener),
      removeEventListener: () => {},
    })
    vi.stubGlobal("CSS", { escape: (value: string) => value })
    installInputModality()
    return listeners.get("keydown")!
  }

  /** A container with no matching item: ghostExit looks for it only when it means to fade. */
  function container() {
    return { querySelector: vi.fn(() => null) } as unknown as HTMLElement & { querySelector: ReturnType<typeof vi.fn> }
  }

  it("still fades a live removal long after the last key press", () => {
    const keydown = keyboardDocument()
    vi.spyOn(performance, "now").mockReturnValue(1_000)
    keydown({ key: "j" })
    vi.spyOn(performance, "now").mockReturnValue(10_000)
    const list = container()

    ghostExit(list, "a")

    expect(list.querySelector).toHaveBeenCalled()
  })

  it("skips the fade for a removal right after a key press", () => {
    const keydown = keyboardDocument()
    vi.spyOn(performance, "now").mockReturnValue(1_000)
    keydown({ key: "Backspace" })
    vi.spyOn(performance, "now").mockReturnValue(1_200)
    const list = container()

    ghostExit(list, "a")

    expect(list.querySelector).not.toHaveBeenCalled()
  })

  it("markKeyboardCause keeps a slow keyboard save instant unless the user switched to pointer", () => {
    const keydown = keyboardDocument()
    vi.spyOn(performance, "now").mockReturnValue(1_000)
    keydown({ key: "Enter" })
    vi.spyOn(performance, "now").mockReturnValue(3_500)
    expect(isRecentKeyboardIntent(3_500)).toBe(false)

    markKeyboardCause()
    expect(isRecentKeyboardIntent(3_500)).toBe(true)

    document.documentElement.dataset.mtInput = "pointer"
    vi.spyOn(performance, "now").mockReturnValue(4_000)
    markKeyboardCause()
    expect(isRecentKeyboardIntent(4_000)).toBe(false)
  })
})

type FakeTransition = {
  ready: Promise<void>
  finished: Promise<void>
  updateCallbackDone: Promise<void>
}

function stubDocument(options: {
  mtInput?: string
  startViewTransition?: (callback: () => void) => FakeTransition
}) {
  const dataset: Record<string, string> = {}
  if (options.mtInput) dataset.mtInput = options.mtInput
  const documentStub = {
    documentElement: { dataset },
    startViewTransition: options.startViewTransition,
  }
  vi.stubGlobal("document", documentStub)
  return dataset
}

function stubReducedMotion(reduce: boolean) {
  vi.stubGlobal("window", { matchMedia: () => ({ matches: reduce }) })
}

function fakeTransition(callback: () => void): FakeTransition {
  callback()
  const settled = Promise.resolve()
  return { ready: settled, finished: settled, updateCallbackDone: settled }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("isKeyboardIntent and prefersReducedMotion", () => {
  it("are false without a DOM", () => {
    expect(isKeyboardIntent()).toBe(false)
    expect(prefersReducedMotion()).toBe(false)
  })

  it("read the input modality attribute and the media query", () => {
    stubDocument({ mtInput: "keyboard" })
    stubReducedMotion(true)
    expect(isKeyboardIntent()).toBe(true)
    expect(prefersReducedMotion()).toBe(true)
  })
})

describe("viewTransition", () => {
  it("runs the update synchronously when startViewTransition is missing", async () => {
    const dataset = stubDocument({})
    stubReducedMotion(false)
    const update = vi.fn()

    const handle = viewTransition(update, { type: "sidebar" })

    expect(update).toHaveBeenCalledTimes(1)
    expect(dataset.mtVt).toBeUndefined()
    await expect(handle.updated).resolves.toBeUndefined()
    await expect(handle.finished).resolves.toBeUndefined()
  })

  it("skips the transition for keyboard intent", async () => {
    const start = vi.fn(fakeTransition)
    const dataset = stubDocument({ mtInput: "keyboard", startViewTransition: start })
    stubReducedMotion(false)
    const update = vi.fn()

    const handle = viewTransition(update, { type: "sidebar" })

    expect(update).toHaveBeenCalledTimes(1)
    expect(start).not.toHaveBeenCalled()
    expect(dataset.mtVt).toBeUndefined()
    await expect(handle.updated).resolves.toBeUndefined()
  })

  it("skips the transition under reduced motion", () => {
    const start = vi.fn(fakeTransition)
    stubDocument({ mtInput: "pointer", startViewTransition: start })
    stubReducedMotion(true)
    const update = vi.fn()

    viewTransition(update)

    expect(update).toHaveBeenCalledTimes(1)
    expect(start).not.toHaveBeenCalled()
  })

  it("runs a typed transition for pointer input and clears the type when finished", async () => {
    const start = vi.fn(fakeTransition)
    const dataset = stubDocument({ mtInput: "pointer", startViewTransition: start })
    stubReducedMotion(false)
    const update = vi.fn()

    const handle = viewTransition(update, { type: "sidebar" })

    expect(start).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenCalledTimes(1)
    expect(dataset.mtVt).toBe("sidebar")
    await handle.updated
    await handle.finished
    expect(dataset.mtVt).toBeUndefined()
  })

  it("swallows the AbortError of a skipped transition", async () => {
    const abort = Object.assign(new Error("skipped"), { name: "AbortError" })
    const start = vi.fn((callback: () => void) => {
      callback()
      return {
        ready: Promise.reject(abort),
        finished: Promise.resolve(),
        updateCallbackDone: Promise.reject(abort),
      }
    })
    stubDocument({ startViewTransition: start })
    stubReducedMotion(false)

    const handle = viewTransition(() => {}, { type: "sidebar" })

    await expect(handle.updated).resolves.toBeUndefined()
    await expect(handle.finished).resolves.toBeUndefined()
  })
})
