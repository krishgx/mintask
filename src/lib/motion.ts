import { flushSync } from "react-dom"

/**
 * Motion helpers shared by the home and tickets surfaces.
 */

export const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)"
export const EASE_IN_OUT = "cubic-bezier(0.77, 0, 0.175, 1)"

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "Fn", "FnLock", "Hyper", "Super", "OS"])

/** `performance.now()` of the last non-modifier key press, for `isRecentKeyboardIntent`. */
let lastKeyAt = Number.NEGATIVE_INFINITY

/** Window in which a list change counts as caused by the user's own key press. */
export const KEYBOARD_CAUSE_MS = 1000

/**
 * Tracks whether the last input was the keyboard or a pointer, on
 * `<html data-mt-input>`. Call from a `useEffect` (after hydration, so the
 * server HTML never carries the attribute) and return its cleanup.
 */
export function installInputModality(): () => void {
  const root = document.documentElement
  const set = (value: "keyboard" | "pointer") => {
    if (root.dataset.mtInput !== value) root.dataset.mtInput = value
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (MODIFIER_KEYS.has(event.key)) return
    lastKeyAt = performance.now()
    set("keyboard")
  }
  const onPointerDown = () => set("pointer")
  document.addEventListener("keydown", onKeyDown, true)
  document.addEventListener("pointerdown", onPointerDown, true)
  return () => {
    document.removeEventListener("keydown", onKeyDown, true)
    document.removeEventListener("pointerdown", onPointerDown, true)
  }
}

/** True when the most recent input was a (non-modifier) key press. */
export function isKeyboardIntent(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.mtInput === "keyboard"
}

/**
 * Keyboard intent that is also fresh: the last key press was within `withinMs`.
 * Async changes (live updates from agents) arrive long after any key press,
 * so they keep their motion even when the keyboard was used last.
 */
export function isRecentKeyboardIntent(now: number, withinMs = KEYBOARD_CAUSE_MS): boolean {
  return isKeyboardIntent() && now - lastKeyAt <= withinMs
}

/**
 * Refreshes the keyboard-cause clock right before applying the result of a
 * keyboard-started save or delete, so a slow server round trip (past
 * `KEYBOARD_CAUSE_MS`) still lands without gliding. Does nothing if the user
 * switched to a pointer meanwhile.
 */
export function markKeyboardCause(): void {
  if (isKeyboardIntent()) lastKeyAt = performance.now()
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
}

export type ViewTransitionHandle = { updated: Promise<void>; finished: Promise<void> }

function isAbortError(error: unknown): boolean {
  return error instanceof Error ? error.name === "AbortError" : (error as { name?: unknown } | null)?.name === "AbortError"
}

function swallowAbort(error: unknown): void {
  if (!isAbortError(error)) throw error
}

/** The transition that currently owns `data-mt-vt`, so an older one never clears a newer one's type. */
let activeTransition: unknown = null

/**
 * Runs `update` inside a view transition when one is worth showing; otherwise
 * applies it synchronously and returns already-resolved promises. Keyboard
 * intent, reduced motion and browsers without the API all get the instant path.
 * Move focus on `updated`, which settles once the new DOM is committed.
 */
export function viewTransition(update: () => void, opts: { type?: "sidebar" | "theme" } = {}): ViewTransitionHandle {
  const done: ViewTransitionHandle = { updated: Promise.resolve(), finished: Promise.resolve() }
  if (
    typeof document === "undefined" ||
    typeof document.startViewTransition !== "function" ||
    prefersReducedMotion() ||
    isKeyboardIntent()
  ) {
    flushSync(update)
    return done
  }

  const root = document.documentElement
  if (opts.type) root.dataset.mtVt = opts.type
  else delete root.dataset.mtVt
  const transition = document.startViewTransition(() => flushSync(update))
  activeTransition = transition
  // A skipped transition rejects `ready` with an AbortError; nobody awaits it here.
  transition.ready.catch(swallowAbort)
  const finished = transition.finished.catch(swallowAbort).finally(() => {
    if (activeTransition === transition) {
      activeTransition = null
      delete root.dataset.mtVt
    }
  })
  return { updated: transition.updateCallbackDone.catch(swallowAbort), finished }
}

const ANIMATION_CLASSES = ["mt-enter", "mt-enter-down", "mt-settle", "mt-done-glow"]

/** Done glow timeline (projects UI spec 7.3): 120ms in, 280ms out, 400ms in all (`--mt-dur-glow`). */
export const GLOW_IN_MS = 120
export const GLOW_OUT_MS = 280

export type GlowPhase = "full" | "in" | "out"

/**
 * Plays the soft Done glow on `element` through its `.mt-done-glow::after`
 * overlay; only the overlay's opacity animates. "full" runs in then out (no
 * glide), "in" holds at full (on a gliding clone), "out" fades from full (the
 * real card revealed when the glide lands).
 */
export function playDoneGlow(element: HTMLElement, phase: GlowPhase = "full"): Animation | null {
  if (typeof element.animate !== "function") return null
  element.classList.add("mt-done-glow")
  const keyframes =
    phase === "in"
      ? [{ opacity: 0 }, { opacity: 1 }]
      : phase === "out"
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [{ opacity: 0 }, { opacity: 1, offset: GLOW_IN_MS / (GLOW_IN_MS + GLOW_OUT_MS) }, { opacity: 0 }]
  const animation = element.animate(keyframes, {
    duration: phase === "in" ? GLOW_IN_MS : phase === "out" ? GLOW_OUT_MS : GLOW_IN_MS + GLOW_OUT_MS,
    easing: EASE_OUT,
    fill: phase === "in" ? "forwards" : "none",
    pseudoElement: "::after",
  })
  if (phase !== "in") {
    const clear = () => element.classList.remove("mt-done-glow")
    animation.addEventListener("finish", clear)
    animation.addEventListener("cancel", clear)
  }
  return animation
}

/**
 * Fades a detached clone of `[data-flip-key=key]` out in place, so the caller
 * can remove the real item in the same tick and let siblings close the gap.
 * A removal right after a key press (the user's own) is instant; live
 * removals keep their fade even when the keyboard was used last.
 */
export function ghostExit(container: HTMLElement | null, key: string): void {
  if (!container || isRecentKeyboardIntent(performance.now())) return
  const source = container.querySelector<HTMLElement>(`[data-flip-key="${CSS.escape(key)}"]`)
  if (!source) return

  if (getComputedStyle(container).position === "static") container.style.position = "relative"
  const box = container.getBoundingClientRect()
  const rect = source.getBoundingClientRect()

  const clone = source.cloneNode(true) as HTMLElement
  clone.removeAttribute("data-flip-key")
  clone.removeAttribute("id")
  for (const element of [clone, ...clone.querySelectorAll<HTMLElement>(ANIMATION_CLASSES.map((name) => `.${name}`).join(","))]) {
    element.classList.remove(...ANIMATION_CLASSES)
  }
  clone.setAttribute("aria-hidden", "true")
  clone.inert = true
  Object.assign(clone.style, {
    position: "absolute",
    top: `${rect.top - box.top - container.clientTop + container.scrollTop}px`,
    left: `${rect.left - box.left - container.clientLeft + container.scrollLeft}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    margin: "0",
    pointerEvents: "none",
    animation: "none",
  })
  container.appendChild(clone)

  const keyframes = prefersReducedMotion()
    ? [{ opacity: 1 }, { opacity: 0 }]
    : [
        { opacity: 1, transform: "scale(1)" },
        { opacity: 0, transform: "scale(0.97)" },
      ]
  const animation = clone.animate(keyframes, { duration: 140, easing: EASE_OUT, fill: "forwards" })
  const remove = () => clone.remove()
  animation.addEventListener("finish", remove)
  animation.addEventListener("cancel", remove)
}
