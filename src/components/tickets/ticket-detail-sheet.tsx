"use client"

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react"
import { Copy, Ellipsis, Link, RotateCw, Trash2 } from "lucide-react"

import {
  addNoteAction,
  deleteTicketAction,
  getTicketDetailAction,
  updateTicketAction,
  type TicketActionResult,
} from "@/actions/tickets"
import { BlockerPicker } from "@/components/tickets/blocker-picker"
import {
  BlockedBySection,
  BlockerSection,
  ChildrenSection,
  CopyBriefButton,
  DescriptionField,
  DueDateProperty,
  isHttpUrl,
  ModelProperty,
  OpenPrButton,
  PropertyMenu,
  sectionLabelClass,
  TextProperty,
  TitleField,
  type BlockedByItem,
  type MenuOption,
} from "@/components/tickets/ticket-detail-fields"
import { NoteComposer, TicketNotes } from "@/components/tickets/ticket-detail-notes"
import {
  BOARD_STATUSES,
  KIND_META,
  KindIcon,
  STATUS_META,
  StatusDot,
} from "@/components/tickets/ticket-meta"
import {
  PRIORITY_OPTIONS,
  priorityFromValue,
  priorityValue,
} from "@/components/tickets/ticket-priority-options"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Separator } from "@/components/ui/separator"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet"
import { compareBoardOrder } from "@/hooks/use-tickets"
import { isKeyboardIntent, markKeyboardCause } from "@/lib/motion"
import { blockerRefusalMessage } from "@/lib/tickets/blocker-candidates"
import { blockerLists } from "@/lib/tickets/board-blockers"
import { projectPath } from "@/lib/tickets/project-routes"
import {
  TICKET_KINDS,
  type TicketKind,
  type TicketStatus,
} from "@/lib/tickets/status"
import type {
  TicketDetailDTO,
  TicketDTO,
  TicketNoteDTO,
} from "@/lib/tickets/types"
import { cn } from "@/lib/utils"

/*
 * Ticket detail sheet (spec sections 11 and 12). Open state is the URL's
 * `ticket` param, owned by the page. The sheet loads the detail itself and
 * reports saved and deleted tickets back so the board stays in step.
 */

type Patch = Parameters<typeof updateTicketAction>[1]

type DetailResult =
  | { key: string; request: number; status: "ready"; detail: TicketDetailDTO }
  | { key: string; request: number; status: "error" | "not_found" }

type SaveState =
  | { state: "idle" | "saving" | "saved" | "faded" }
  | { state: "error"; label: string; retry: RetryAction }

type RetryAction =
  | { kind: "save"; patch: Patch; optimistic?: Partial<TicketDTO> }
  | { kind: "delete" }

const NO_PARENT = "__none"

function omitKeys<T extends object>(value: T, keys: string[]): T {
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !keys.includes(key))
  ) as T
}

const skeletonClass =
  "animate-pulse rounded-md bg-foreground/[0.06] motion-reduce:animate-none"

export type TicketDetailSheetProps = {
  /** The URL's `ticket` param; null closes the sheet. */
  ticketKey: string | null
  /** Active project key; a ticket from another project shows "not found". */
  projectKey: string | null
  isPhone: boolean
  /** Every ticket on the board, for parent options, children and links. */
  boardTickets: TicketDTO[]
  /** Shows another ticket in this sheet (parent link, child rows). */
  onNavigate: (key: string) => void
  onClose: () => void
  onTicketSaved: (ticket: TicketDTO) => void
  onTicketDeleted: (ticket: TicketDTO) => void
  /** A note was added (+1) or its send failed (-1), to keep counts current. */
  onNoteCountChange?: (ticketId: string, delta: number) => void
}

export function TicketDetailSheet({
  ticketKey,
  projectKey,
  isPhone,
  boardTickets,
  onNavigate,
  onClose,
  onTicketSaved,
  onTicketDeleted,
  onNoteCountChange,
}: TicketDetailSheetProps) {
  // Keep the last key while the sheet animates out, and refetch on every
  // open or navigation so notes from agents are fresh.
  const [shownKey, setShownKey] = useState(ticketKey)
  const [previousKey, setPreviousKey] = useState(ticketKey)
  const [request, setRequest] = useState(0)
  if (ticketKey !== previousKey) {
    setPreviousKey(ticketKey)
    if (ticketKey !== null) {
      setShownKey(ticketKey)
      setRequest((value) => value + 1)
    }
  }

  const [result, setResult] = useState<DetailResult | null>(null)
  useEffect(() => {
    if (!shownKey) return
    let cancelled = false
    const key = shownKey
    getTicketDetailAction(key)
      .then((response) => {
        if (cancelled) return
        setResult(
          response.ok
            ? { key, request, status: "ready", detail: response.data }
            : {
                key,
                request,
                status:
                  response.error.code === "not_found" ||
                  response.error.code === "validation_failed"
                    ? "not_found"
                    : "error",
              }
        )
      })
      .catch(() => {
        if (!cancelled) setResult({ key, request, status: "error" })
      })
    return () => {
      cancelled = true
    }
  }, [shownKey, request])

  const phase =
    !result || result.key !== shownKey || result.request !== request || !projectKey
      ? "loading"
      : result.status === "ready" && result.detail.ticket.project !== projectKey
        ? "not_found"
        : result.status

  const updateDetail = useCallback(
    (update: (detail: TicketDetailDTO) => TicketDetailDTO) => {
      setResult((previous) =>
        previous && previous.status === "ready"
          ? { ...previous, detail: update(previous.detail) }
          : previous
      )
    },
    []
  )

  const scrollRef = useRef<HTMLDivElement>(null)
  const detail = phase === "ready" && result?.status === "ready" ? result.detail : null
  const ticketId = detail?.ticket.id
  const ticketAddress = detail?.ticket.key

  const sendNote = useCallback(
    async (text: string) => {
      if (!ticketAddress || !ticketId) return false
      const tempId = `pending-${Date.now()}`
      const pending: TicketNoteDTO = {
        id: tempId,
        author: "me",
        text,
        model: null,
        created_at: new Date().toISOString(),
      }
      const countNote = (delta: number) => {
        updateDetail((current) => ({
          ...current,
          ticket: {
            ...current.ticket,
            note_count: Math.max(0, current.ticket.note_count + delta),
          },
        }))
        onNoteCountChange?.(ticketId, delta)
      }
      updateDetail((current) => ({
        ...current,
        notes: [...current.notes, pending],
      }))
      countNote(1)
      window.requestAnimationFrame(() => {
        const element = scrollRef.current
        element?.scrollTo({ top: element.scrollHeight })
      })

      let response: TicketActionResult<TicketNoteDTO> | null = null
      try {
        response = await addNoteAction(ticketAddress, { text })
      } catch {
        response = null
      }
      const saved = response?.ok ? response.data : null
      updateDetail((current) => ({
        ...current,
        notes: saved
          ? current.notes.map((note) => (note.id === tempId ? saved : note))
          : current.notes.filter((note) => note.id !== tempId),
      }))
      if (!saved) countNote(-1)
      return saved !== null
    },
    [ticketAddress, ticketId, updateDetail, onNoteCountChange]
  )

  const scrollClass = cn(
    "no-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain pb-6 outline-none",
    isPhone ? "px-4" : "px-6"
  )

  return (
    <Sheet
      open={ticketKey !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <SheetContent
        side={isPhone ? "bottom" : "right"}
        className={
          isPhone
            ? "h-[92dvh] data-[side=bottom]:h-[92dvh] gap-0 rounded-t-2xl p-0 pb-[env(safe-area-inset-bottom)]"
            : "gap-0 p-0 data-[side=right]:w-[min(560px,100%)] data-[side=right]:sm:max-w-[560px]"
        }
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          scrollRef.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          if (!shownKey) return
          const card = document.querySelector<HTMLElement>(
            `[data-ticket-id="${CSS.escape(shownKey)}"]`
          )
          if (!card) return
          event.preventDefault()
          card.focus()
        }}
        onEscapeKeyDown={(event) => {
          // First Esc in an edited field reverts it (the field handles that).
          const active = document.activeElement
          if (active instanceof HTMLElement && active.dataset.dirty === "true") {
            event.preventDefault()
          }
        }}
      >
        <SheetTitle className="sr-only">Ticket {shownKey}</SheetTitle>
        <SheetDescription className="sr-only">
          Edit details and add notes.
        </SheetDescription>

        <div
          ref={scrollRef}
          tabIndex={-1}
          aria-busy={phase === "loading" ? true : undefined}
          className={scrollClass}
        >
          {detail ? (
            <TicketDetailBody
              key={detail.ticket.id}
              detail={detail}
              isPhone={isPhone}
              boardTickets={boardTickets}
              updateDetail={updateDetail}
              onNavigate={onNavigate}
              onTicketSaved={onTicketSaved}
              onTicketDeleted={onTicketDeleted}
            />
          ) : phase === "loading" ? (
            <DetailSkeleton />
          ) : phase === "not_found" ? (
            <DetailMessage
              text={`${shownKey} isn't in this project.`}
              action="Close"
              onAction={onClose}
            />
          ) : (
            <DetailMessage
              text={`Couldn't load ${shownKey}.`}
              action="Try again"
              retry
              onAction={() => setRequest((value) => value + 1)}
            />
          )}
        </div>

        {ticketId ? (
          <NoteComposer key={ticketId} isPhone={isPhone} onSend={sendNote} />
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

function DetailSkeleton() {
  return (
    <div aria-hidden="true" className="pt-5">
      <div className={cn(skeletonClass, "h-3 w-16")} />
      <div className={cn(skeletonClass, "mt-3 h-6 w-3/4")} />
      <div className="mt-5 grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-1">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="contents">
            <div className={cn(skeletonClass, "my-2 h-3 w-14")} />
            <div className={cn(skeletonClass, "h-7")} />
          </div>
        ))}
      </div>
      <div className={cn(skeletonClass, "mt-10 h-20")} />
    </div>
  )
}

function DetailMessage({
  text,
  action,
  retry = false,
  onAction,
}: {
  text: string
  action: string
  retry?: boolean
  onAction: () => void
}) {
  return (
    <div
      role={retry ? "alert" : undefined}
      className="flex h-full min-h-48 flex-col items-center justify-center text-center"
    >
      <p className="text-3 text-muted-foreground">{text}</p>
      <Button
        type="button"
        variant="outline"
        className="mt-4 h-8 rounded-full px-3.5"
        onClick={onAction}
      >
        {retry ? <RotateCw /> : null}
        {action}
      </Button>
    </div>
  )
}

function SaveStatus({
  save,
  onRetry,
}: {
  save: SaveState
  onRetry: () => void
}) {
  return (
    <span aria-live="polite" className="flex items-center text-2">
      {save.state === "saving" ? (
        <span className="text-muted-foreground">Saving…</span>
      ) : save.state === "saved" || save.state === "faded" ? (
        <span
          className={cn(
            "text-muted-foreground transition-opacity duration-300",
            save.state === "faded" && "opacity-0"
          )}
        >
          Saved
        </span>
      ) : save.state === "error" ? (
        <span className="flex items-center gap-1.5 text-destructive">
          {save.label}
          <Button
            type="button"
            variant="link"
            size="xs"
            className="relative h-auto px-0 text-2 before:absolute before:-inset-x-2 before:top-1/2 before:h-11 before:-translate-y-1/2"
            onClick={onRetry}
          >
            Retry
          </Button>
        </span>
      ) : null}
    </span>
  )
}

const STATUS_OPTIONS: MenuOption<TicketStatus>[] = BOARD_STATUSES.map(
  (status) => ({
    value: status,
    label: STATUS_META[status].label,
    icon: <StatusDot status={status} />,
  })
)

const KIND_OPTIONS: MenuOption<TicketKind>[] = TICKET_KINDS.map((kind) => ({
  value: kind,
  label: KIND_META[kind].label,
  icon: <KindIcon kind={kind} />,
}))

function TicketDetailBody({
  detail,
  isPhone,
  boardTickets,
  updateDetail,
  onNavigate,
  onTicketSaved,
  onTicketDeleted,
}: {
  detail: TicketDetailDTO
  isPhone: boolean
  boardTickets: TicketDTO[]
  updateDetail: (update: (detail: TicketDetailDTO) => TicketDetailDTO) => void
  onNavigate: (key: string) => void
  onTicketSaved: (ticket: TicketDTO) => void
  onTicketDeleted: (ticket: TicketDTO) => void
}) {
  const ticket = detail.ticket
  const ids = useId()
  const fieldId = (name: string) => `${ids}-${name}`

  const [save, setSave] = useState<SaveState>({ state: "idle" })
  const saveSeq = useRef(0)
  useEffect(() => {
    if (save.state !== "saved") return
    const timer = window.setTimeout(() => setSave({ state: "faded" }), 1500)
    return () => window.clearTimeout(timer)
  }, [save])

  const setTicket = useCallback(
    (update: (ticket: TicketDTO) => TicketDTO) =>
      updateDetail((current) => ({ ...current, ticket: update(current.ticket) })),
    [updateDetail]
  )

  /*
   * Changes whose save failed and that have not been saved since. "Not saved,
   * Retry" stays up while any are left, even when other fields save fine;
   * Retry re-sends all of them, and saving a field again clears its entry.
   */
  const unsaved = useRef<{ patch: Patch; optimistic?: Partial<TicketDTO> } | null>(
    null
  )
  const showUnsaved = () => {
    const failed = unsaved.current
    if (!failed) return false
    setSave({
      state: "error",
      label: "Not saved",
      retry: { kind: "save", patch: failed.patch, optimistic: failed.optimistic },
    })
    return true
  }

  /**
   * Saves `patch` and resolves to the server's answer (null when the request
   * failed). `retry: false` keeps a failure out of "Not saved, Retry", for
   * changes that report their own refusals (blockers).
   */
  async function commit(
    patch: Patch,
    optimistic?: Partial<TicketDTO>,
    { retry = true }: { retry?: boolean } = {}
  ): Promise<TicketActionResult<TicketDTO> | null> {
    const seq = ++saveSeq.current
    const keyboard = isKeyboardIntent()
    // The pre-save values of the optimistic fields, to roll back on failure.
    const previous = optimistic
      ? (Object.fromEntries(
          Object.keys(optimistic).map((field) => [
            field,
            ticket[field as keyof TicketDTO],
          ])
        ) as Partial<TicketDTO>)
      : undefined
    if (optimistic) setTicket((current) => ({ ...current, ...optimistic }))
    setSave({ state: "saving" })
    let response: TicketActionResult<TicketDTO> | null = null
    try {
      response = await updateTicketAction(ticket.key, patch)
    } catch {
      response = null
    }
    if (response?.ok) {
      const saved = response.data
      if (keyboard) markKeyboardCause()
      setTicket(() => saved)
      onTicketSaved(saved)
      const failed = unsaved.current
      if (failed) {
        const rest = omitKeys(failed.patch, Object.keys(patch))
        unsaved.current =
          Object.keys(rest).length > 0
            ? {
                patch: rest,
                optimistic:
                  failed.optimistic &&
                  omitKeys(failed.optimistic, Object.keys(optimistic ?? {})),
              }
            : null
      }
      if (!showUnsaved() && seq === saveSeq.current) setSave({ state: "saved" })
      return response
    }
    if (previous && optimistic) {
      // Only fields still showing this attempt's value; a newer change wins.
      setTicket((current) => {
        const next = { ...current }
        for (const field of Object.keys(previous) as (keyof TicketDTO)[]) {
          if (current[field] === optimistic[field]) {
            Object.assign(next, { [field]: previous[field] })
          }
        }
        return next
      })
    }
    if (!retry) {
      if (!showUnsaved() && seq === saveSeq.current) setSave({ state: "idle" })
      return response
    }
    const failed = unsaved.current
    unsaved.current = {
      patch: { ...failed?.patch, ...patch },
      optimistic:
        failed?.optimistic || optimistic
          ? { ...failed?.optimistic, ...optimistic }
          : undefined,
    }
    showUnsaved()
    return response
  }

  // Board data is live; the detail payload is the fallback.
  const onBoard = boardTickets.some((item) => item.id === ticket.id)
  const parent =
    boardTickets.find((item) => item.id === ticket.parent_id) ??
    (detail.parent && detail.parent.id === ticket.parent_id ? detail.parent : null)
  const children =
    ticket.kind !== "milestone"
      ? []
      : onBoard
        ? boardTickets
            .filter((item) => item.parent_id === ticket.id)
            .sort(compareBoardOrder)
        : detail.children
  const blockerLinks = blockerLists(ticket, boardTickets, detail)

  /*
   * "Blocked by" edits (design spec 5.3). The list shows the unsaved keys
   * while a save is in flight; each save sends the whole list, and a refusal
   * drops back to the last saved list with a message.
   */
  const [pendingBlockers, setPendingBlockers] = useState<{
    keys: string[]
    adding: string[]
  } | null>(null)
  const [blockerMessage, setBlockerMessage] = useState<string | null>(null)
  const blockerSeq = useRef(0)
  const savedBlockerKeys =
    boardTickets.find((item) => item.id === ticket.id)?.blocked_by ??
    ticket.blocked_by
  const blockerKeys = pendingBlockers?.keys ?? savedBlockerKeys
  const blockedByItems: BlockedByItem[] = blockerKeys.flatMap((key) => {
    const blocker =
      blockerLinks.blockedBy.find((item) => item.key === key) ??
      boardTickets.find((item) => item.key === key)
    return blocker
      ? [{ ticket: blocker, pending: pendingBlockers?.adding.includes(key) ?? false }]
      : []
  })

  async function saveBlockers(keys: string[], added?: string) {
    const seq = ++blockerSeq.current
    setPendingBlockers((current) => ({
      keys,
      adding: [
        ...(current?.adding ?? []).filter((key) => keys.includes(key)),
        ...(added ? [added] : []),
      ],
    }))
    const response = await commit({ blocked_by: keys }, undefined, {
      retry: false,
    })
    if (!response?.ok) {
      setBlockerMessage(blockerRefusalMessage(response ? response.error : null))
    }
    // A newer edit is still saving and owns the list.
    if (seq !== blockerSeq.current) return
    setPendingBlockers(null)
    if (response?.ok) setBlockerMessage(null)
  }

  const parentChoices = boardTickets
    .filter((item) => item.kind === "milestone" && item.id !== ticket.id)
    .sort((a, b) => a.number - b.number)
  if (parent && !parentChoices.some((item) => item.id === parent.id)) {
    parentChoices.unshift(parent)
  }
  const parentOptions: MenuOption<string>[] = [
    { value: NO_PARENT, label: "No parent" },
    ...parentChoices.map((item) => ({
      value: item.id,
      label: `${item.key} ${item.title}`,
    })),
  ]

  // Overflow menu and delete.
  const [confirmOpen, setConfirmOpen] = useState(false)
  async function runDelete() {
    const seq = ++saveSeq.current
    const keyboard = isKeyboardIntent()
    setSave({ state: "saving" })
    let response: TicketActionResult<string> | null = null
    try {
      response = await deleteTicketAction(ticket.key)
    } catch {
      response = null
    }
    if (response?.ok) {
      if (keyboard) markKeyboardCause()
      setSave({ state: "idle" })
      onTicketDeleted(ticket)
      return
    }
    if (seq === saveSeq.current) {
      setSave({ state: "error", label: "Not deleted", retry: { kind: "delete" } })
    }
  }

  function retry() {
    if (save.state !== "error") return
    const action = save.retry
    if (action.kind === "delete") void runDelete()
    else void commit(action.patch, action.optimistic)
  }

  function copy(text: string) {
    void navigator.clipboard?.writeText(text).catch(() => {})
  }

  function ticketLink() {
    const url = new URL(projectPath(ticket.project), window.location.origin)
    url.searchParams.set("ticket", ticket.key)
    return url.toString()
  }

  const labelClass = "text-3 text-muted-foreground"

  return (
    <>
      <div
        className={cn(
          // Pinned with the sheet's background so content scrolls under it,
          // never under the close button that sits on this row.
          "sticky top-0 z-10 -mb-2 flex min-h-14 items-center gap-1.5 bg-popover pt-3 pb-4 pr-12 text-2 text-muted-foreground",
          isPhone ? "-mx-4 pl-4" : "-mx-6 pl-6"
        )}
      >
        <KindIcon kind={ticket.kind} />
        <span className="sr-only">{KIND_META[ticket.kind].label}</span>
        <span className="font-mono tabular-nums">{ticket.key}</span>
        {ticket.parent ? (
          <>
            <span aria-hidden="true">·</span>
            <span>in</span>
            <button
              type="button"
              onClick={() => onNavigate(ticket.parent ?? "")}
              aria-label={`Open parent ${ticket.parent}`}
              className="relative rounded-sm font-mono tabular-nums underline before:absolute before:-inset-x-1 before:top-1/2 before:h-11 before:-translate-y-1/2 decoration-foreground/30 underline-offset-2 outline-none hover:text-foreground hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {ticket.parent}
            </button>
          </>
        ) : null}
        <span className="ml-auto flex items-center gap-1">
          <SaveStatus save={save} onRetry={retry} />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="relative rounded-full text-muted-foreground before:absolute before:-inset-2.5 hover:text-foreground"
                aria-label="More actions"
              >
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto min-w-40">
              <DropdownMenuItem onSelect={() => copy(ticket.key)}>
                <Copy />
                Copy ID
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => copy(ticketLink())}>
                <Link />
                Copy link
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => setConfirmOpen(true)}
              >
                <Trash2 />
                Delete ticket
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </div>

      <TitleField
        value={ticket.title}
        onCommit={(title) => void commit({ title })}
      />

      <div className="mt-5 grid grid-cols-[88px_minmax(0,1fr)] items-center gap-x-3 gap-y-1">
        <span id={fieldId("status")} className={labelClass}>
          Status
        </span>
        <PropertyMenu
          labelId={fieldId("status")}
          value={ticket.status}
          options={STATUS_OPTIONS}
          onChange={(status) => void commit({ status }, { status })}
        />

        <span id={fieldId("kind")} className={labelClass}>
          Kind
        </span>
        <PropertyMenu
          labelId={fieldId("kind")}
          value={ticket.kind}
          options={KIND_OPTIONS}
          onChange={(kind) => void commit({ kind }, { kind })}
        />

        <span id={fieldId("priority")} className={labelClass}>
          Priority
        </span>
        <PropertyMenu
          labelId={fieldId("priority")}
          value={priorityValue(ticket.priority)}
          options={PRIORITY_OPTIONS}
          onChange={(value) => {
            const priority = priorityFromValue(value)
            void commit({ priority }, { priority })
          }}
        />

        <span id={fieldId("due")} className={labelClass}>
          Due date
        </span>
        <DueDateProperty
          labelId={fieldId("due")}
          value={ticket.due_date}
          status={ticket.status}
          onChange={(due_date) => void commit({ due_date }, { due_date })}
        />

        <label htmlFor={fieldId("milestone")} className={labelClass}>
          Milestone
        </label>
        <TextProperty
          id={fieldId("milestone")}
          value={ticket.milestone}
          placeholder="Add milestone"
          onCommit={(milestone) => void commit({ milestone })}
        />

        {ticket.kind !== "milestone" ? (
          <>
            <span id={fieldId("parent")} className={labelClass}>
              Parent
            </span>
            <PropertyMenu
              labelId={fieldId("parent")}
              value={parent?.id ?? NO_PARENT}
              options={parentOptions}
              onChange={(value) => {
                const next = parentChoices.find((item) => item.id === value)
                void commit(
                  { parent: next ? next.key : null },
                  { parent_id: next?.id ?? null, parent: next?.key ?? null }
                )
              }}
            />
          </>
        ) : null}

        <label htmlFor={fieldId("brief")} className={labelClass}>
          Brief
        </label>
        <TextProperty
          id={fieldId("brief")}
          value={ticket.brief_path}
          placeholder="Add brief path"
          className="font-mono"
          trailing={
            ticket.brief_path ? <CopyBriefButton path={ticket.brief_path} /> : null
          }
          onCommit={(brief_path) => void commit({ brief_path })}
        />

        <label htmlFor={fieldId("pr")} className={labelClass}>
          PR
        </label>
        <TextProperty
          id={fieldId("pr")}
          value={ticket.pr_url}
          placeholder="Add pull request link"
          trailing={isHttpUrl(ticket.pr_url) ? <OpenPrButton url={ticket.pr_url} /> : null}
          onCommit={(pr_url) => void commit({ pr_url })}
        />

        <ModelProperty
          labelId={fieldId("model")}
          labelClassName={labelClass}
          model={ticket.model}
        />
      </div>

      <Separator className="my-5" />
      <h3 className={sectionLabelClass}>Description</h3>
      <DescriptionField
        value={ticket.body}
        onCommit={(body) => void commit({ body })}
      />

      <Separator className="my-5" />
      <div className="flex flex-col gap-5">
        <BlockedBySection
          id={fieldId("blocked-by")}
          items={blockedByItems}
          message={blockerMessage}
          picker={
            <BlockerPicker
              ticket={ticket}
              boardTickets={boardTickets}
              blockers={blockerKeys}
              onAdd={(blocker) =>
                void saveBlockers([...blockerKeys, blocker.key], blocker.key)
              }
              onRefuse={setBlockerMessage}
            />
          }
          onOpen={(item) => onNavigate(item.key)}
          onRemove={(item) =>
            void saveBlockers(blockerKeys.filter((key) => key !== item.key))
          }
        />
        <BlockerSection
          id={fieldId("blocks")}
          label="Blocks"
          items={blockerLinks.blocks}
          onOpen={(item) => onNavigate(item.key)}
        />
      </div>

      {ticket.kind === "milestone" ? (
        <>
          <Separator className="my-5" />
          <ChildrenSection
            items={children}
            onOpen={(child) => onNavigate(child.key)}
          />
        </>
      ) : null}

      <Separator className="my-5" />
      <h3 className={sectionLabelClass}>Notes</h3>
      <TicketNotes notes={detail.notes} />

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {ticket.key}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its notes are deleted too. Child tickets stay and lose their
              parent. This can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => void runDelete()}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
