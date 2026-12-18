"use client"

import { useCallback, useMemo } from "react"
import { usePathname, useSearchParams } from "next/navigation"

import {
  DEFAULT_VIEW,
  TICKET_VIEWS,
  type TicketsView,
} from "@/components/tickets/tickets-view"
import {
  parseBlockerParam,
  parseFreeListParam,
  parseListParam,
  parseSortParam,
  PRIORITY_FILTERS,
  type BlockerFilter,
  type PriorityFilter,
  type TicketSort,
} from "@/lib/tickets/filters"
import {
  isTicketStatus,
  TICKET_KINDS,
  TICKET_STATUSES,
  type TicketKind,
  type TicketStatus,
} from "@/lib/tickets/status"

export { NO_MILESTONE, NO_PRIORITY } from "@/lib/tickets/filters"

/** The project comes from the path (`/projects/KEY`), not from here. */
export type TicketParams = {
  /** Missing or unknown means `milestones` (`DEFAULT_VIEW`). */
  view: TicketsView
  /** Status filter, board order; empty means all statuses. */
  statuses: TicketStatus[]
  /** Priority filter, `PRIORITY_FILTERS` order; empty means all. */
  priorities: PriorityFilter[]
  milestone: string | null
  kinds: TicketKind[]
  /** Model short names ("Opus 5.5"), URL order; empty means all. */
  models: string[]
  /** Blocked or Ready; null means any. */
  blockers: BlockerFilter | null
  q: string
  ticket: string | null
  /** Phone Board only: the selected lane tab. */
  lane: TicketStatus
  /** Table only; null means board order. */
  sort: TicketSort | null
}

export type TicketParamsPatch = Partial<
  Record<
    | "view"
    | "status"
    | "priority"
    | "milestone"
    | "kind"
    | "model"
    | "blockers"
    | "q"
    | "ticket"
    | "lane"
    | "sort",
    string | null
  >
>

/**
 * Board state in the URL (board redesign spec section 2). Must render inside
 * Suspense because it reads `useSearchParams`. Writes replace the history
 * entry unless `push` is asked for, which only opening a ticket does.
 */
export function useTicketParams() {
  const searchParams = useSearchParams()
  const pathname = usePathname()
  // Key on the serialized query string, not the ReadonlyURLSearchParams
  // instance: a server-action RSC refresh hands back a fresh object for the
  // same URL, which would otherwise invalidate filters and live motion scopes.
  const search = searchParams.toString()

  const params = useMemo<TicketParams>(() => {
    const current = new URLSearchParams(search)
    const view = current.get("view")
    const lane = current.get("lane")
    return {
      view: (TICKET_VIEWS as readonly string[]).includes(view ?? "")
        ? (view as TicketsView)
        : DEFAULT_VIEW,
      statuses: parseListParam(current.get("status"), TICKET_STATUSES),
      priorities: parseListParam(current.get("priority"), PRIORITY_FILTERS),
      milestone: current.get("milestone")?.trim() || null,
      kinds: parseListParam(current.get("kind"), TICKET_KINDS),
      models: parseFreeListParam(current.get("model")),
      blockers: parseBlockerParam(current.get("blockers")),
      q: current.get("q") ?? "",
      ticket: current.get("ticket")?.trim() || null,
      lane: isTicketStatus(lane) ? lane : "in_progress",
      sort: parseSortParam(current.get("sort")),
    }
  }, [search])

  const setParams = useCallback(
    (patch: TicketParamsPatch, options: { push?: boolean } = {}) => {
      // Read the live URL so debounced writes never undo a newer change.
      const next = new URLSearchParams(window.location.search)
      for (const [name, value] of Object.entries(patch)) {
        if (value === null || value === undefined || value === "") {
          next.delete(name)
        } else {
          next.set(name, value)
        }
      }
      const query = next.toString()
      const href = query ? `${pathname}?${query}` : pathname
      // The page never reads these params on the server (tickets and the
      // detail sheet load on the client), so every write skips the router's
      // server round trip. Next integrates the native History API with
      // `useSearchParams` (docs/01-app/01-getting-started/
      // 04-linking-and-navigating.md, "Native History API"). Going through
      // the router would also let a debounced search write discard a pending
      // project switch or ticket open.
      if (options.push) window.history.pushState(null, "", href)
      else window.history.replaceState(null, "", href)
    },
    [pathname]
  )

  return { params, setParams }
}
