/**
 * The browser half of the panel harness. Bundled — never run — by
 * `tools/panel-harness.mjs`, which inlines the IIFE into `.harness/panel.html`.
 *
 * WHY A REAL PAGE RATHER THAN A SERIALIZED SNAPSHOT
 *
 * Every number a Figma comparison cares about is a *used* value: the height a
 * 24px row actually resolves to, what `color-mix()` computes the field well to,
 * where a `1fr 1fr` grid puts the second column at 260px. JSDOM has no layout
 * and no `color-mix`, so a snapshot taken there can only report what the
 * stylesheet says, which is the thing under test. So the panel is built in a
 * real Chromium, from the real modules, over a real selected element — and the
 * measurements come out of `getBoundingClientRect` and `getComputedStyle`.
 *
 * Nothing here re-implements a control. The panel is stood up by the shipped
 * `installInspector` over a context from the shipped `createContext`, so the
 * tab strip, the section order, and every field are the ones a user sees. The
 * only invented parts are the two things the editor gets from outside itself:
 * a bridge (the vendored React Rewrite engine) and a page to select in.
 */

import { setChangeStateForTest, setNoteMissing } from "../src/annotations/change-state"
import { updateSettings } from "../src/annotations/store"
import { markEditsSent, recordEdit, setLanding } from "../src/annotations/journal"
import { addAnnotation, markNotesSent } from "../src/annotations/store"
import { createContext } from "../src/core/context"
import { shellCss } from "../src/core/css"
import { el } from "../src/core/dom"
import { tokens } from "../src/core/tokens"
import { applyAccent as applyEditorAccent } from "../src/core/accent"
import { installInspector } from "../src/panels/inspector/index"
import { installAnnotations } from "../src/annotations/canvas"
import { noteMcpAgent } from "../src/annotations/agent-run"
import { installSpacingHandles } from "../src/canvas/spacing-handles"
import { createWriter } from "../src/core/writer"
import { setMode } from "../src/core/store"
import { installToolbar } from "../src/shell/toolbar"
import { installRulers } from "../src/shell/rulers"
import { installSelectionFrame } from "../src/canvas/selection"
import { routeOf } from "../src/board/pages"

const SOURCE_FILE = "app/(marketing)/pricing/page.tsx"

/**
 * Seed the outbox so the Changes tab has something to be.
 *
 * An empty Changes tab is one sentence and a button, which measures nothing:
 * the rows, their badges, the index discs and the action column only exist once
 * there is something owed. Both KINDS are seeded because they render
 * differently — a note is prose the designer typed, an edit is a property the
 * writer spelled — and the tab's whole job is to show them as one list.
 *
 * Three edit states as well, because the badge is the control most likely to
 * drift: one already in the files, one the writer can spell but has not
 * committed, and one it cannot express at all.
 */
function seedOutbox(target) {
  const rect = target.getBoundingClientRect()
  const at = (comment, kind) =>
    addAnnotation({
      kind,
      comment,
      url: location.href,
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      target: {
        selector: "section.pricing-card",
        componentName: "PricingCard",
        tagName: "section",
        filePath: SOURCE_FILE,
        lineNumber: 24,
      },
      selectedText: null,
      element: target,
    })

  at("This card should use the elevated surface token, not a hand-rolled shadow.", "element")
  at("Spacing between the price and the CTA looks tight at 390px.", "region")

  recordEdit({ property: "padding", from: "16px", to: "20px 24px", element: target, written: true })
  recordEdit({ property: "gap", from: "8px", to: "16px", element: target, written: false })
  recordEdit({
    property: "box-shadow",
    from: "none",
    to: "0 8px 30px rgba(0,0,0,0.4)",
    element: target,
    written: false,
  })
}

/**
 * One row in every state a send can end in, for the Changes tab's pictures:
 * unsent, Sent, Working, Done, Adapted, Not applied and Rejected, in that
 * order. `?scene=states`. The states are put in place with the change-state
 * test seam, so no server is involved; the words and the ink are the shipped
 * ones.
 */
function seedStates(target) {
  const rect = target.getBoundingClientRect()
  const note = (comment) =>
    addAnnotation({
      kind: "element",
      comment,
      url: location.href,
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      target: { selector: "section.pricing-card", componentName: "PricingCard", tagName: "section", filePath: SOURCE_FILE, lineNumber: 24 },
      selectedText: null,
      element: target,
    })
  const at = "2026-11-25T18:00:00.000Z"
  const sendNote = (record, id) => markNotesSent([record.id], at, id, undefined, new Map([[record.id, 1]]))
  const sendEdit = (record, id) => markEditsSent([record.id], at, id, new Map([[record.id, 1]]))

  note("The price needs more room above the button.")
  sendNote(note("Spacing between the price and the CTA looks tight at 390px."), "chg-sent")
  sendEdit(recordEdit({ property: "gap", from: "8px", to: "16px", element: target }), "chg-working")
  sendNote(note("This card should use the elevated surface token, not a hand-rolled shadow."), "chg-done")
  const adapted = recordEdit({ property: "padding-left", from: "16px", to: "20px", element: target })
  sendEdit(adapted, "chg-adapted")
  const missing = recordEdit({ property: "border-radius", from: "12px", to: "16px", element: document.body })
  sendEdit(missing, "chg-missing")
  sendNote(note("Use the brand blue for the heading."), "chg-rejected")

  setChangeStateForTest({ id: "chg-sent", state: "sent" })
  setChangeStateForTest({ id: "chg-working", state: "working" })
  // The agent's own note for the item, which the Done row shows after its word.
  setChangeStateForTest({
    id: "chg-done",
    state: "done",
    summary: "Swapped the shadow for the shadow-elevated token.",
    results: [{ item: 1, resolution: "applied", note: "Replaced the hand-rolled shadow with shadow-elevated on PricingCard." }],
  })
  setChangeStateForTest({ id: "chg-adapted", state: "done", summary: "Used pl-6, the nearest step on the spacing scale." })
  setChangeStateForTest({ id: "chg-missing", state: "done", summary: "Set rounded-2xl on the card." })
  setChangeStateForTest({
    id: "chg-rejected",
    state: "rejected",
    summary: "The brand palette has no blue; left the heading as it is.",
  })
  setLanding(adapted.id, { kind: "adapted", now: "24px" })
  setLanding(missing.id, { kind: "missing", now: "12px" })
}

/**
 * `?scene=not-found` (roadmap 1.10): the states rows, then a note whose
 * element the page no longer has, unsent, and a sent one, as the canvas marks
 * them once the route has settled. The canvas is not mounted in a panel
 * scene, so the mark is put in place with the same setter it uses.
 */
function seedNotFound(target) {
  seedStates(target)
  const rect = target.getBoundingClientRect()
  const gone = (comment) =>
    addAnnotation({
      kind: "element",
      comment,
      url: location.href,
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      target: { selector: "#harness-gone", componentName: "PromoBanner", tagName: "aside", filePath: SOURCE_FILE, lineNumber: 40 },
      selectedText: null,
      element: null,
    })
  const unsent = gone("Drop the promo banner's border.")
  const sent = gone("The banner's close button needs a label.")
  markNotesSent([sent.id], "2026-11-25T18:00:00.000Z", "chg-gone", undefined, new Map([[sent.id, 1]]))
  setChangeStateForTest({ id: "chg-gone", state: "sent" })
  setNoteMissing(unsent.id, 0)
  setNoteMissing(sent.id, 0)
  // Item 7 of the wave-4 ui lane: an unsent edit on a component used in 6
  // places says "Used in 6 places" in its head line (no server here, so
  // the usage route is answered in its shape).
  const real = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const url = String(input)
    if (url.includes("/component/usage?")) {
      const name = new URL(url, location.href).searchParams.get("name")
      return new Response(JSON.stringify({ name, count: 6, truncated: false, refused: "" }), { status: 200, headers: { "content-type": "application/json" } })
    }
    return real(input, init)
  }
  const shared = recordEdit({ property: "opacity", from: "1", to: "0.9", element: target })
  if (shared?.target) shared.target.componentName = "PricingCard"
}

/* ---------- roadmap wave 3: the pins' three looks over a light and a dark page ---------- */

/**
 * `?scene=pins`: two small product pages side by side, one light and one dark,
 * each with a pin in every look a send can give it: open (unsent, and
 * Rejected), working (Working) and finished (Done, and an Adapted edit). The
 * pins are the shipped canvas layer (`installAnnotations`) over real
 * elements; the states come from the change-state test seam. The board is
 * shot instead of the panel (`#harness-pins`), once per editor theme.
 */
function buildPinBoard() {
  const board = document.createElement("div")
  board.id = "harness-pins"
  // Two columns, so the round-6 indigo page takes a second row and the board
  // still fits beside a 260px inspector.
  board.setAttribute("style", "display:grid;grid-template-columns:repeat(2,max-content);gap:24px;padding:32px;width:max-content;font-family:ui-sans-serif, system-ui, sans-serif")
  const pages = {}
  for (const tone of ["light", "dark"]) {
    const dark = tone === "dark"
    const ink = dark ? "#f2f4f7" : "#0c1014"
    const muted = dark ? "#9aa3ad" : "#5f6670"
    const page = document.createElement("div")
    page.setAttribute(
      "style",
      `width:340px;padding:36px 24px 24px;border-radius:12px;background:${dark ? "#0f1115" : "#ffffff"};box-shadow:0 1px 3px rgba(0,0,0,0.12);color:${ink}`
    )
    const heading = document.createElement("h2")
    heading.textContent = "Plans for every team"
    heading.setAttribute("style", "margin:0 0 6px;font-size:20px;font-weight:650")
    const lede = document.createElement("p")
    lede.textContent = "Start free. Upgrade when your team grows."
    lede.setAttribute("style", `margin:0 0 28px;font-size:13px;color:${muted}`)
    const row = document.createElement("div")
    row.setAttribute("style", "display:flex;gap:12px")
    const plan = (name, price, accent) => {
      const card = document.createElement("div")
      card.setAttribute(
        "style",
        `flex:1;padding:24px 16px 16px;border-radius:12px;background:${dark ? "#1b1f26" : "#f4f6f8"};${accent ? `outline:2px solid ${dark ? "#7c93ff" : "#2f56c4"}` : ""}`
      )
      const title = document.createElement("div")
      title.textContent = name
      title.setAttribute("style", `font-size:12px;color:${muted}`)
      const amount = document.createElement("div")
      amount.textContent = price
      amount.setAttribute("style", "margin:8px 0 16px;font-size:24px;font-weight:650")
      const cta = document.createElement("button")
      cta.type = "button"
      cta.textContent = "Choose"
      cta.setAttribute(
        "style",
        `width:100%;height:32px;border:0;border-radius:8px;background:${accent ? (dark ? "#7c93ff" : "#2f56c4") : dark ? "#2a303a" : "#e3e7ec"};color:${accent ? (dark ? "#0f1115" : "#fff") : ink};font:inherit;font-size:13px`
      )
      card.append(title, amount, cta)
      return { card, amount, cta }
    }
    const starter = plan("Starter", "$0", false)
    const team = plan("Team", "$12", true)
    row.append(starter.card, team.card)
    page.append(heading, lede, row)
    board.append(page)
    pages[tone] = { heading, lede, starter, team }
  }
  // Round 6: a page in the pin's own indigo (journey c's box), where the
  // working arc used to vanish: one working pin and one open pin on it.
  const accent = document.createElement("div")
  accent.setAttribute("style", "width:220px;padding:36px 24px 24px;border-radius:12px;background:#4a5df9;color:#ffffff")
  const accentHeading = document.createElement("h2")
  accentHeading.textContent = "Pro plan"
  accentHeading.setAttribute("style", "margin:0 0 6px;font-size:20px;font-weight:650")
  const accentLede = document.createElement("p")
  accentLede.textContent = "Plans scale with your team."
  accentLede.setAttribute("style", "margin:0;font-size:13px")
  accent.append(accentHeading, accentLede)
  board.append(accent)
  pages.accent = { heading: accentHeading, lede: accentLede }
  // Round 6 review M1: a nav whose links sit 8px apart and a button pair 8px
  // apart, where a pin in the gutter used to land on the left neighbour.
  const bar = document.createElement("div")
  bar.setAttribute("style", "width:340px;padding:20px 24px;border-radius:12px;background:#ffffff;box-shadow:0 1px 3px rgba(0,0,0,0.12);color:#0c1014;display:grid;gap:20px")
  const nav = document.createElement("nav")
  nav.setAttribute("style", "display:flex;gap:8px;font-size:13px")
  const links = ["Overview", "Pricing", "Docs", "Blog"].map((name) => {
    const link = document.createElement("a")
    link.href = "#"
    link.textContent = name
    link.setAttribute("style", "color:#0c1014;text-decoration:none;line-height:20px")
    nav.append(link)
    return link
  })
  const pair = document.createElement("div")
  pair.setAttribute("style", "display:flex;gap:8px")
  const [cancel, save] = ["Cancel", "Save"].map((name) => {
    const action = document.createElement("button")
    action.type = "button"
    action.textContent = name
    action.setAttribute("style", `height:32px;padding:0 14px;border:0;border-radius:8px;font:inherit;font-size:13px;background:${name === "Save" ? "#2f56c4" : "#e3e7ec"};color:${name === "Save" ? "#fff" : "#0c1014"}`)
    pair.append(action)
    return action
  })
  bar.append(nav, pair)
  board.append(bar)
  pages.bar = { pricing: links[1], docs: links[2], cancel, save }
  return { board, pages }
}

/**
 * `?scene=pins-drawing` (Scootch phase, item 1): drawing in Notes mode on the
 * pin board, through the shipped canvas with real pointer input. The driver
 * reads this plan and moves Playwright's mouse along it, so the strokes are
 * sampled, timed and inked as a hand's would be. In page order: the dark page,
 * a loop round the Team price's button and an arrow with a two-barb head at
 * the heading, saved; the indigo page, an underline under its heading, saved;
 * the light page, the same loop and arrow, left in its composer with the words
 * typed (`pins-drawing`) or saved (`pins-drawing-saved`). Viewport px.
 */
function drawingPlan(pages, saveLast) {
  const box = (element) => element.getBoundingClientRect()
  const loopRound = (element, pad = 10) => {
    const r = box(element)
    const cx = r.left + r.width / 2
    const cy = r.top + r.height / 2
    const rx = r.width / 2 + pad
    const ry = r.height / 2 + pad
    // A hand's loop: a little more than once round, starting top right, the
    // end overshooting its start.
    return Array.from({ length: 81 }, (_, i) => {
      const a = -0.6 - (i / 80) * Math.PI * 2.15
      return [cx + rx * Math.cos(a) * (1 + 0.04 * Math.sin(i / 10)), cy + ry * Math.sin(a)]
    })
  }
  const arrowAt = (from, heading) => {
    const f = box(from)
    const h = box(heading)
    const start = [f.left + f.width / 2 - 8, f.top - 16]
    const tip = [h.left + Math.min(h.width, 200) / 2 + 30, h.bottom + 6]
    const shaft = Array.from({ length: 48 }, (_, i) => {
      const t = i / 47
      // A slight bow, as a wrist draws it.
      return [start[0] + (tip[0] - start[0]) * t + Math.sin(t * Math.PI) * 10, start[1] + (tip[1] - start[1]) * t]
    })
    const angle = Math.atan2(tip[1] - start[1], tip[0] - start[0])
    const barb = (side) => {
      const a = angle + Math.PI + side * 0.5
      const end = [tip[0] + Math.cos(a) * 22, tip[1] + Math.sin(a) * 22]
      return Array.from({ length: 9 }, (_, i) => [end[0] + (tip[0] - end[0]) * (i / 8), end[1] + (tip[1] - end[1]) * (i / 8)])
    }
    return [shaft, barb(1), barb(-1)]
  }
  const underline = (element) => {
    const r = box(element)
    return Array.from({ length: 36 }, (_, i) => [r.left + (r.width * 0.9 * i) / 35, r.bottom + 3 + Math.sin(i / 8) * 1.5])
  }
  return [
    { strokes: [loopRound(pages.dark.team.cta), ...arrowAt(pages.dark.team.cta, pages.dark.heading)], comment: "Make this the primary one", save: true },
    { strokes: [underline(pages.accent.heading)], comment: "One size smaller", save: true },
    { strokes: [loopRound(pages.light.team.cta), ...arrowAt(pages.light.team.cta, pages.light.heading)], comment: "Make this the primary one", save: saveLast },
  ]
}

function seedPins(pages) {
  const at = "2026-11-26T10:00:00.000Z"
  const note = (element, comment) => {
    const rect = element.getBoundingClientRect()
    return addAnnotation({
      kind: "element",
      comment,
      url: location.href,
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      target: { selector: "h2", componentName: "Pricing", tagName: element.tagName.toLowerCase(), filePath: SOURCE_FILE, lineNumber: 12 },
      selectedText: null,
      element,
    })
  }
  for (const tone of ["light", "dark"]) {
    const page = pages[tone]
    // Open: unsent.
    note(page.heading, "Tighten the heading to 18px.")
    // Working.
    const working = note(page.starter.amount, "Use the display type style for prices.")
    markNotesSent([working.id], at, `chg-pins-working-${tone}`, undefined, new Map([[working.id, 1]]))
    setChangeStateForTest({ id: `chg-pins-working-${tone}`, state: "working" })
    // Finished: Done.
    const done = note(page.team.amount, "Make the Team price the accent colour.")
    markNotesSent([done.id], at, `chg-pins-done-${tone}`, undefined, new Map([[done.id, 1]]))
    setChangeStateForTest({ id: `chg-pins-done-${tone}`, state: "done", summary: "Set text-primary on the Team price." })
    // Open: Rejected.
    const rejected = note(page.starter.cta, "Make Choose a link, not a button.")
    markNotesSent([rejected.id], at, `chg-pins-rejected-${tone}`, undefined, new Map([[rejected.id, 1]]))
    setChangeStateForTest({ id: `chg-pins-rejected-${tone}`, state: "rejected", summary: "A link would break the checkout form." })
    // Finished: an Adapted edit.
    const adapted = recordEdit({ property: "padding-left", from: "16px", to: "20px", element: page.team.cta })
    markEditsSent([adapted.id], at, `chg-pins-adapted-${tone}`, new Map([[adapted.id, 1]]))
    setChangeStateForTest({ id: `chg-pins-adapted-${tone}`, state: "done" })
    setLanding(adapted.id, { kind: "adapted", now: "24px", changeId: `chg-pins-adapted-${tone}` })
    // Not found on this page (roadmap 1.10): a note whose selector names
    // nothing now. The canvas marks it once the page has settled (about 3.5 s), so
    // the driver waits before it shoots a pins scene.
    const lede = page.lede.getBoundingClientRect()
    addAnnotation({
      kind: "element",
      comment: "Say who the free plan is for.",
      url: location.href,
      rect: { x: lede.right - 40, y: lede.y + window.scrollY, width: 40, height: lede.height },
      target: { selector: `#harness-gone-${tone}`, componentName: "Pricing", tagName: "p", filePath: SOURCE_FILE, lineNumber: 14, text: "" },
      selectedText: null,
      element: null,
    })
  }
  // Round 6: working and open pins on the indigo page.
  const working = note(pages.accent.heading, "Tighten the heading to 18px.")
  markNotesSent([working.id], at, "chg-pins-working-accent", undefined, new Map([[working.id, 1]]))
  setChangeStateForTest({ id: "chg-pins-working-accent", state: "working" })
  note(pages.accent.lede, "Say who it is for.")
  // Round 6 review M1: pins on the second link and the second button, two on
  // Save to show the fan stays in its own column.
  note(pages.bar.pricing, "Rename to Plans.")
  note(pages.bar.save, "Say Save changes.")
  note(pages.bar.save, "Make it the only filled button.")
  // Round 6 re-review N3: a third on Save went up onto the nav row; it goes on
  // along Save's top now.
  note(pages.bar.save, "Round its corners to 6px.")
}

/* ---------- roadmap phase 2: the run card, Send to, the action row ---------- */

const RUN_FILES = ["src/components/PriceCard.tsx", "src/styles/tokens.css"]

/** The editor's run routes, answered in the contract's shapes (no server here). */
function stubRunRoutes(logOf) {
  const real = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const url = String(input)
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
    if (url.endsWith("/agent/agents")) {
      return json(200, { agents: [{ id: "cloudcode", name: "CloudCode" }, { id: "jetski", name: "JetSki" }] })
    }
    if (url.includes("/changes?ids=")) return json(404, { error: "harness" })
    if (url.includes("/agent/run?id=")) return json(200, { run: logOf() })
    if (url.endsWith("/agent/run/undo")) {
      return json(200, {
        ok: false, reason: "changed-since", message: "Some files changed after this run, so nothing was undone.",
        conflicts: [{ path: RUN_FILES[0], why: "edited" }], restored: [],
      })
    }
    // A send that never answers, so the button stays "Sending…" for the picture.
    if (url.endsWith("/agent")) return new Promise(() => {})
    return real(input, init)
  }
}

/** Three rows, all sent in one change, as a run's send leaves them. */
function seedRunRows(target, changeId) {
  const rect = target.getBoundingClientRect()
  const at = "2026-11-26T09:00:00.000Z"
  const note = addAnnotation({
    kind: "element",
    comment: "The price needs more room above the button.",
    url: location.href,
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    target: { selector: "section.pricing-card", componentName: "PricingCard", tagName: "section", filePath: SOURCE_FILE, lineNumber: 24 },
    selectedText: null,
    element: target,
  })
  const gap = recordEdit({ property: "gap", from: "8px", to: "16px", element: target })
  const pad = recordEdit({ property: "padding-left", from: "16px", to: "24px", element: target })
  markNotesSent([note.id], at, changeId, undefined, new Map([[note.id, 1]]))
  markEditsSent([gap.id, pad.id], at, changeId, new Map([[gap.id, 2], [pad.id, 3]]))
  return [gap, pad]
}

/** The `run` of 3.3 for one card state. */
function runFor(state, extra = {}) {
  const live = ["queued", "starting", "working", "permission"].includes(state)
  return {
    id: "run_harness", agentId: "cloudcode", agentName: "CloudCode", state,
    message: null, activity: null,
    startedAt: Date.now() - 42_000, endedAt: live ? null : Date.now(),
    permissions: [], files: [], undo: live ? "none" : "ready", undoReason: null,
    where: { repo: "acme-web", branch: "main", added: live ? null : 12, removed: live ? null : 3 },
    proof: state === "done" ? {
      lines: [
        { path: "src/components/PriceCard.tsx", line: 14, old: "p-4", new: "p-6" },
        { path: "src/components/PriceCard.tsx", line: 22, old: "gap-2", new: "gap-4" },
        { path: "src/features/checkout/summary/OrderSummaryPanel.tsx", line: 118, old: "16px", new: "24px" },
        { path: "src/components/PriceCard.tsx", line: 31, old: null, new: "<Badge tone=\"sale\" />" },
        { path: "src/components/Badge.tsx", change: "created", lines: 18 },
      ],
      moreLines: 7, moreFiles: 0,
    } : null,
    ...extra,
  }
}

const RUN_SCENES = {
  "run-queued": () => ({ change: "working", run: runFor("queued") }),
  "run-starting": () => ({ change: "working", run: runFor("starting") }),
  "run-working": () => ({ change: "working", run: runFor("working", { activity: "Editing src/components/PriceCard.tsx" }) }),
  "run-permission": () => ({
    change: "working",
    run: runFor("permission", {
      permissions: [{
        requestId: "perm_1", title: "Run npm run lint -- --fix src/components/PriceCard.tsx", kind: "execute",
        options: [{ id: "opt-a", name: "Allow", kind: "allow_once" }, { id: "opt-b", name: "Reject", kind: "reject_once" }],
      }],
    }),
  }),
  "run-done": () => ({ change: "done", summary: "Raised the card padding to p-6 and set the gap to gap-4.", run: runFor("done", { files: RUN_FILES }) }),
  "run-done-many": () => ({ change: "done", run: runFor("done", { files: [...RUN_FILES, "src/app/page.tsx", "src/lib/price.ts"] }) }),
  "run-done-none": () => ({ change: "done", run: runFor("done", { files: [], undo: "none" }) }),
  "run-saving": () => ({ change: "done", run: runFor("done", { files: RUN_FILES, undo: "saving" }) }),
  "run-stopped": () => ({ change: "rejected", summary: "Stopped.", run: runFor("stopped", { files: RUN_FILES, message: "Stopped." }) }),
  "run-failed": () => ({
    change: "rejected",
    run: runFor("failed", { files: [], undo: "none", message: "CloudCode closed before it finished. Its last words were: connection reset by peer." }),
  }),
  "run-signin": () => ({
    change: "rejected",
    run: runFor("needs-sign-in", { files: [], undo: "none", message: "CloudCode needs you to sign in. Run cloudcode in a terminal once, then send again." }),
  }),
  "run-undone": () => ({ change: "done", run: runFor("done", { files: RUN_FILES, undo: "done" }) }),
  "run-armed": () => ({ change: "done", run: runFor("done", { files: RUN_FILES }), press: ["undo"] }),
  "run-conflict": () => ({ change: "done", run: runFor("done", { files: RUN_FILES }), press: ["undo", "undo"] }),
  "run-log": () => ({
    change: "working",
    run: runFor("working", { activity: "Running npm test" }),
    press: ["toggle"],
  }),
  "run-log-done": () => ({ change: "done", run: runFor("done", { files: RUN_FILES }), press: ["toggle"] }),
  // Round 5: the proof rows of journey a at 260px (font-semibold → font-bold,
  // rounded-xl → rounded-[20px]), a value longer than a line, and a line added.
  "run-proof": () => ({
    change: "done",
    run: runFor("done", {
      files: ["src/App.jsx", "src/components/PriceCard.tsx"],
      where: { repo: "my-app", branch: "main", added: 4, removed: 3 },
      proof: {
        lines: [
          { path: "src/App.jsx", line: 5, old: "font-semibold", new: "font-bold" },
          { path: "src/App.jsx", line: 8, old: "rounded-xl", new: "rounded-[20px]" },
          { path: "src/components/PriceCard.tsx", line: 31, old: "bg-gradient-to-r from-sky-500 via-blue-500 to-indigo-600", new: "bg-gradient-to-br from-sky-400 to-violet-700" },
          { path: "src/components/PriceCard.tsx", line: 40, old: null, new: "<Badge tone=\"sale\" />" },
        ],
        moreLines: 0, moreFiles: 0,
      },
    }),
    press: ["toggle"],
  }),
  // Round 5: the log open on a working run whose file already changed, while
  // the log's own read has no step yet (journey a, "No steps yet.").
  "run-log-lag": () => ({
    change: "working",
    run: runFor("working", { activity: "Editing src/App.jsx", files: ["src/App.jsx"], where: { repo: "my-app", branch: "main", added: null, removed: null } }),
    log: { ...HARNESS_LOG, state: "working", text: "", steps: [], files: [] },
    press: ["toggle"],
  }),
  // The same run stopped after its step, the log open on what it did.
  "run-log-stopped": () => ({
    change: "rejected",
    summary: "Stopped.",
    run: runFor("stopped", { files: ["src/App.jsx"], message: "Stopped.", where: { repo: "my-app", branch: "main", added: 1, removed: 1 } }),
    log: { ...HARNESS_LOG, state: "stopped", text: "", steps: [{ id: "c1", title: "Edit src/App.jsx", kind: "edit", status: "completed", paths: [] }], files: ["src/App.jsx"] },
    press: ["toggle"],
  }),
  "run-stopped-none": () => ({ change: "rejected", summary: "Stopped.", run: runFor("stopped", { files: [], undo: "none", message: "Stopped." }) }),
  "run-stopped-silent": () => ({ change: "rejected", summary: "Stopped: CloudCode said nothing for 5 minutes.", run: runFor("stopped", { files: RUN_FILES, message: "Stopped: CloudCode said nothing for 5 minutes." }) }),
  // Decision set D8: a done run that ended on a "Question:" line; its change stays open.
  "run-question": () => ({
    change: "working",
    run: runFor("done", { files: RUN_FILES, question: "Should the sale badge use the brand red or the warning orange? The design tokens have both." }),
  }),
  // Round 6 (journey a item 5): the same with its log open, whose words end
  // on the question line: the question shows once, in order.
  "run-question-log": () => ({
    change: "working",
    run: runFor("done", { files: ["src/App.jsx"], where: { repo: "app", branch: "main", added: 1, removed: 1 }, proof: null, question: "Should the tile match the box's 20px radius too?" }),
    log: { ...HARNESS_LOG, text: "I can round the box.\n\nQuestion: Should the tile match the box's 20px radius too?", steps: [], files: ["src/App.jsx"] },
    press: ["toggle"],
  }),
  // Round 6 (journey a item 4): a stopped run whose edits the page already
  // shows: the rows keep Done and say it was before the stop.
  "run-stopped-landed": () => ({
    change: "rejected",
    summary: "Stopped.",
    landed: true,
    run: runFor("stopped", { files: ["src/App.jsx"], message: "Stopped." }),
  }),
  // Unsent draft note alongside an active session with fallback sent items (clearOnCopy on).
  "run-working-drafts": () => ({
    change: "working",
    skipSentRows: true,
    drafts: ["one more"],
    run: runFor("working", {
      activity: "Searching the project",
      projectName: "Agent Studio",
      groupName: "Dec iterations",
      sessionUrl: "http://localhost:4096/s/demo",
      sentItems: [{ id: "sent_1", kind: "note", text: "Those should not be using the chip style here" }],
    }),
  }),
  // Unsent draft note alongside an active session with live sent rows (clearOnCopy off).
  "run-working-live-drafts": () => ({
    change: "working",
    drafts: ["one more"],
    run: runFor("working", {
      activity: "Searching the project",
      projectName: "Agent Studio",
      groupName: "Dec iterations",
      sessionUrl: "http://localhost:4096/s/demo",
    }),
  }),
}

const HARNESS_LOG = {
  id: "run_harness", agentId: "cloudcode", agentName: "CloudCode", state: "done", message: null, startedAt: 0, endedAt: 0,
  text: "Raised the card padding to p-6 and set the gap between the price and the button to gap-4. The left padding now uses pl-6, the nearest step on the spacing scale.",
  steps: [
    { id: "c1", title: "Read src/components/PriceCard.tsx", kind: "read", status: "completed", paths: [] },
    { id: "c2", title: "Edit src/components/PriceCard.tsx", kind: "edit", status: "completed", paths: [] },
    { id: "c3", title: "Edit src/styles/tokens.css", kind: "edit", status: "completed", paths: [] },
    { id: "c4", title: "Run npm run lint", kind: "execute", status: "failed", paths: [] },
    { id: "c5", title: "Run npm test", kind: "execute", status: "in_progress", paths: [] },
  ],
  permissions: [], files: RUN_FILES, undo: "ready", undoReason: null,
}

/**
 * Seeds one Phase 2 scene. Returns what to press once the Changes tab shows,
 * as card control names (`toggle`, `undo`) or `send`.
 */
function seedPhase2(scene, target) {
  const run = RUN_SCENES[scene]
  const spec = run?.()
  stubRunRoutes(() => spec?.log ?? HARNESS_LOG)
  if (spec) {
    const edits = spec.skipSentRows ? [] : seedRunRows(target, "chg-run")
    if (spec.drafts?.length) {
      const rect = target.getBoundingClientRect()
      for (const comment of spec.drafts) {
        addAnnotation({
          kind: "element",
          comment,
          url: location.href,
          rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          target: { selector: "section.pricing-card", componentName: "PricingCard", tagName: "section", filePath: SOURCE_FILE, lineNumber: 24 },
          selectedText: null,
          element: target,
        })
      }
    }
    setChangeStateForTest({ id: "chg-run", state: spec.change, summary: spec.summary ?? null, run: spec.run })
    // The page checks a done edit itself; here it is told it landed, so the
    // rows show what a landed run leaves.
    if (spec.change === "done" || spec.landed) for (const edit of edits) setLanding(edit.id, { kind: "exact", changeId: "chg-run" })
    return spec.press ?? []
  }
  // Send to with two agents, and the Agent may row under it.
  if (scene === "send-menu" || scene === "policy") {
    seedOutbox(target)
    if (scene === "policy") updateSettings({ sendTarget: "agent:cloudcode", agentPolicy: "edits" })
    return scene === "send-menu" ? ["menu"] : []
  }
  // Roadmap D7: the settings group with Send all when a note is saved on.
  // An agent attached, because the row shows only while Send to agent does.
  if (scene === "send-on-save") {
    seedOutbox(target)
    noteMcpAgent()
    updateSettings({ sendOnSave: true })
    return []
  }
  // The action row in each label state.
  if (scene === "actions-send") {
    seedOutbox(target)
    return []
  }
  if (scene === "actions-sending") {
    seedOutbox(target)
    return ["send"]
  }
  if (scene === "actions-nothing") {
    seedRunRows(target, "chg-run")
    setChangeStateForTest({ id: "chg-run", state: "working", run: runFor("working", { activity: "Reading src/components/PriceCard.tsx" }) })
    return []
  }
  return null
}

/**
 * A page to select in.
 *
 * Deliberately built with `document.createElement` rather than `el()`: `el()`
 * stamps `data-dezzi`, which is what every rule in `shellCss` is scoped
 * under, so a fixture built with it would be styled as chrome and would also be
 * skipped by the editor's own hit filtering.
 *
 * The styles are inline and specific on purpose. Each section below reads the
 * element's *computed* style to decide what to draw and what to put in the
 * fields, so a bare `<button>` renders a Typography section full of browser
 * defaults and no Stroke or Effects section at all. This element is written to
 * be the "typical selected element" the harness is supposed to show: a padded,
 * rounded, bordered, shadowed, text-bearing box inside a flex row.
 */
function buildFixture() {
  const root = document.createElement("div")
  root.id = "harness-app"
  root.setAttribute("style", "padding:40px;font-family:ui-sans-serif,system-ui,sans-serif")

  const card = document.createElement("section")
  card.setAttribute(
    "style",
    [
      "display:flex",
      "flex-direction:row",
      "align-items:center",
      "justify-content:flex-start",
      "gap:16px",
      "padding:20px 24px",
      "width:420px",
      "border-radius:16px",
      "background:#ffffff",
      "box-shadow:0 8px 30px rgba(0,0,0,0.10)",
    ].join(";")
  )

  const heading = document.createElement("h2")
  heading.textContent = "Pro plan"
  heading.setAttribute("style", "margin:0;font-size:18px;font-weight:600;color:#0c1014")

  const target = document.createElement("button")
  target.type = "button"
  target.textContent = "Start free trial"
  target.setAttribute(
    "style",
    [
      "display:inline-flex",
      "align-items:center",
      "justify-content:center",
      "gap:8px",
      "width:168px",
      "height:40px",
      "padding:10px 18px",
      "border:1px solid #2f56c4",
      "border-radius:12px",
      "background:#2f56c4",
      "box-shadow:0 2px 6px rgba(12,16,20,0.24)",
      "color:#ffffff",
      "font-family:ui-sans-serif, system-ui, sans-serif",
      "font-size:14px",
      "font-weight:500",
      "line-height:20px",
      "letter-spacing:0.2px",
      "text-align:center",
      "opacity:1",
    ].join(";")
  )

  /*
   * The button is a flex container with a child AND its own text node, and both
   * halves are load-bearing. `autoLayoutSection` returns null for an element
   * with no element children, so without the chevron there is no Auto layout
   * group — no direction row, no 3x3 pad, no gap or padding controls.
   * `typographySection` returns null unless the element has a direct TEXT node,
   * so moving the label into a span would delete the Typography section
   * instead. A real button with an icon after its label is both at once.
   */
  const chevron = document.createElement("span")
  chevron.textContent = "→"
  chevron.setAttribute("style", "display:inline-block;width:12px;height:12px;line-height:12px")

  target.append(chevron)
  card.append(heading, target)
  root.append(card)

  /*
   * One node per Figma reference state, so `--select=` can put the panel in
   * front of the same kinds of layer the Figma captures show: a plain
   * rectangle, one with mixed corners, a text layer, a frame with no auto
   * layout and a child placed inside it, a vertical list whose rows fill its
   * width, and a grid.
   */
  const add = (tag, style, text) => {
    const node = document.createElement(tag)
    node.setAttribute("style", style)
    if (text) node.textContent = text
    return node
  }
  const shapes = add("div", "display:flex;gap:24px;align-items:flex-start;margin-top:32px;flex-wrap:wrap")
  const box = add("div", "width:120px;height:80px;border-radius:12px;background:#4a5df9")
  const boxMixed = add("div", "width:120px;height:80px;border-radius:4px 12px 20px 0;background:#d9d9d9")
  const paragraph = add(
    "p",
    "margin:0;max-width:220px;font-size:16px;line-height:24px;font-weight:400;color:#1d2026",
    "Plans scale with your team."
  )
  const freeform = add("div", "position:relative;width:320px;height:200px;background:#ffffff;overflow:hidden")
  const absChild = add("div", "position:absolute;left:40px;top:40px;width:80px;height:60px;background:#d9d9d9")
  freeform.append(absChild)
  const list = add(
    "div",
    "display:flex;flex-direction:column;gap:8px;padding:12px;width:240px;background:#ffffff;border-radius:8px"
  )
  const rows = [0, 1, 2].map(() => add("div", "align-self:stretch;height:32px;background:#e9edf0;border-radius:4px"))
  list.append(...rows)
  const grid = add(
    "div",
    "display:grid;grid-template-columns:repeat(2, 1fr);gap:8px;padding:8px;width:200px;background:#ffffff"
  )
  grid.append(...[0, 1, 2, 3].map(() => add("div", "height:40px;background:#e9edf0")))
  shapes.append(box, boxMixed, paragraph, freeform, list, grid)
  root.append(shapes)
  return { root, card, target, heading, box, boxMixed, paragraph, freeform, absChild, list, row: rows[0], grid, shapes }
}

/**
 * The vendored engine, as much of it as the inspector actually asks for.
 *
 * `elementInfo` is the load-bearing one: it is how a DOM node becomes a JSX
 * line, and without it the Position section has no parent to align against and
 * no siblings to arrange among. `send`/`subscribe` carry exactly one exchange
 * here — `getSiblings` -> `siblingsList` — answered on a microtask so the
 * section takes the same "ask, re-render, read the memo" path it takes live.
 */
function buildBridge(nodes) {
  const info = new Map()
  const frame = (componentName, lineNumber) => ({
    componentName,
    filePath: SOURCE_FILE,
    lineNumber,
    columnNumber: 6,
  })
  info.set(nodes.card, {
    tagName: "section",
    ...frame("PricingCard", 18),
    stack: [frame("PricingCard", 18), frame("PricingPage", 9)],
  })
  info.set(nodes.target, {
    tagName: "button",
    ...frame("TrialButton", 24),
    stack: [frame("TrialButton", 24), frame("PricingCard", 18)],
  })
  // The reference-state nodes, each on a line of its own in the same file.
  // The reference-state nodes, each on a line of its own in the same file. They
  // share PricingPage's owner stack, as React reports it, so none of them reads
  // as a component root.
  const extra = {
    shapes: ["div", 33], box: ["div", 34], boxMixed: ["div", 35], paragraph: ["p", 36],
    freeform: ["div", 37], absChild: ["div", 38], list: ["div", 40], row: ["div", 41], grid: ["div", 45],
  }
  for (const [key, [tagName, line]] of Object.entries(extra)) {
    if (!nodes[key]) continue
    info.set(nodes[key], { tagName, ...frame("PricingPage", line), stack: [frame("PricingPage", 9)] })
  }
  // The `simplify` card: one PlanCard (lines 30-40). The card is its root; the
  // rest share its stack, so the header reads Text and Frame, not PlanCard.
  const plan = {
    simplifyCard: ["article", 30], simplifyBadge: ["span", 31], simplifyTitle: ["h3", 32],
    simplifyText: ["p", 33], simplifyStack: ["div", 34], simplifyPrimary: ["button", 35],
    simplifySecondary: ["button", 38], simplifyIcon: ["svg", 39], simplifyFoot: ["div", 40],
    simplifyNote: ["span", 41],
  }
  for (const [key, [tagName, line]] of Object.entries(plan)) {
    if (!nodes[key]) continue
    info.set(nodes[key], { tagName, ...frame("PlanCard", line), stack: [frame("PlanCard", 30), frame("PricingPage", 9)] })
  }
  // Rendered by the card, so it shares the card's owner stack and is not a root.
  info.set(nodes.heading, {
    tagName: "h2",
    ...frame("PricingCard", 20),
    stack: [frame("PricingCard", 18), frame("PricingPage", 9)],
  })

  const listeners = new Set()
  const sent = []

  return {
    version: 1,
    tokens: { colors: {}, shadows: {}, radii: {}, font: "" },
    sent,
    send(message) {
      sent.push(message)
      if (!message || message.type !== "getSiblings") return
      queueMicrotask(() => {
        // Three children around the selection, so arrange offers forward and
        // backward rather than drawing four disabled buttons.
        const reply = {
          type: "siblingsList",
          siblings: [{ lineNumber: 20 }, { lineNumber: 24 }, { lineNumber: 28 }],
        }
        for (const listener of [...listeners]) listener(reply)
      })
    },
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    elementInfo(node) {
      return info.get(node) ?? null
    },
    async elementSourceAsync(node) {
      return info.get(node) ?? null
    },
    async discoverFile() {
      return SOURCE_FILE
    },
    async resolveSourceAt() {
      return null
    },
    hitTest: () => null,
    selectedElement: () => nodes.selected ?? nodes.target,
    refreshGeometry() {},
    toast() {},
    root: () => nodes.root,
  }
}

/**
 * `spacing-snap`: a card with 12px padding, for the canvas spacing handles.
 * Run with `--tokens=demo`, whose spacing scale is 8 / 16 / 24, so a drag of
 * +5px from 12 lands on 16 and the badge names the token.
 */
function buildSpacingCard() {
  const board = document.createElement("div")
  board.id = "harness-spacing"
  board.setAttribute("style", "padding:48px 64px 72px;width:max-content;font-family:ui-sans-serif, system-ui, sans-serif")
  const card = document.createElement("div")
  card.setAttribute("style", "width:280px;padding:12px;border-radius:12px;background:#ffffff;box-shadow:0 1px 3px rgba(0,0,0,0.12);color:#0c1014")
  const title = document.createElement("div")
  title.textContent = "Team plan"
  title.setAttribute("style", "font-size:16px;font-weight:650;margin-bottom:4px")
  const body = document.createElement("div")
  body.textContent = "Shared projects and review links for up to 10 people."
  body.setAttribute("style", "font-size:13px;color:#5f6670")
  card.append(title, body)
  board.append(card)
  return { board, card }
}

/** Hovers the card's top padding, presses its handle and holds a drag at +5px. */
async function holdSpacingDrag(card) {
  const pause = () => new Promise((resolve) => setTimeout(resolve, 120))
  const box = card.getBoundingClientRect()
  const x = box.left + box.width / 2
  const fire = (target, type, y, buttons) =>
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons, clientX: x, clientY: y }))
  fire(card, "pointermove", box.top + 6, 0)
  await pause()
  const handle = document.querySelector(".de-space-handle")
  fire(handle, "pointerdown", box.top + 12, 1)
  fire(handle, "pointermove", box.top + 17, 1)
  await pause()
  return [`spacing drag, badge ${document.querySelector(".de-space-badge")?.textContent ?? "missing"}`]
}

/**
 * `rulers`: the rulers on, the card selected (its band on both rulers), a
 * guide on its top edge and one on its centre, and a third held mid-drag 40px
 * under it so the badge shows; the ten-tool toolbar below. Shoots the window.
 */
async function holdRulers(stage, panel, card) {
  const pause = () => new Promise((resolve) => setTimeout(resolve, 120))
  const root = document.documentElement.style
  root.setProperty("--de-left", "20px")
  root.setProperty("--de-top", "20px")
  root.setProperty("--de-right", `${panel.getBoundingClientRect().width}px`)
  root.setProperty("--de-bar-left", "0px")
  root.setProperty("--de-bar-right", `${panel.getBoundingClientRect().width}px`)
  stage.style.padding = "20px 0 0 20px"
  const box = card.getBoundingClientRect()
  const guides = [
    { axis: "y", at: Math.round(box.top - 20) },
    { axis: "x", at: Math.round((box.left + box.right) / 2 - 20) },
  ]
  // A page of its own, whose list the rulers read when they next paint.
  window.history.pushState(null, "", "#/rulers")
  window.localStorage.setItem(`dezzi:guides:${routeOf(window.location)}`, JSON.stringify(guides))
  window.dispatchEvent(new Event("resize"))
  await pause()
  const top = document.querySelectorAll(".de-rulers canvas.de-ruler")[0]
  const x = box.left + 120
  const fire = (target, type, y, buttons) =>
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons, clientX: x, clientY: y }))
  fire(top, "pointerdown", 10, 1)
  fire(window, "pointermove", box.bottom + 40, 1)
  await pause()
  return [`rulers, badge ${document.querySelector(".de-rulers .de-badge")?.textContent}`]
}

/**
 * Stands the panel up and returns the handles the Node side drives it by.
 *
 * Returns rather than assigns so the page's own bootstrap decides what to hang
 * on `window`; the harness page keeps it all under one `__panelHarness`.
 */
export function mount(options = {}) {
  const theme = options.theme === "light" ? "light" : "dark"

  const style = document.createElement("style")
  style.id = "dezzi-harness-style"
  style.textContent = shellCss
  document.head.append(style)

  // Both selectors the palette is declared on, exactly as `applyTheme` in
  // `shell/toolbar.ts` writes them.
  document.documentElement.setAttribute("data-de-theme", theme)

  const fixture = buildFixture()
  /*
   * `token-match` (with `--tokens=demo`): the button's vertical padding is a
   * typed 16px, equal to spacing/md, beside a horizontal 18px that equals no
   * token; its radius is bound through a variable; its fill and text colours
   * are typed copies of Brand/Primary and Surface/Base. One picture holds a
   * matching number field, a plain one, a bound chip and two matching token
   * fields. The arrow inside is bound to Text/Primary and sits on a red that
   * equals no token, so Selection colors shows all three states beside Fill.
   */
  if (options.scene === "token-match") {
    fixture.target.style.padding = "16px 18px"
    fixture.target.style.setProperty("--hx-radius-md", "12px")
    fixture.target.style.borderRadius = "var(--hx-radius-md)"
    const arrow = fixture.target.lastElementChild
    arrow.style.setProperty("--hx-text-primary", "#0c1014")
    arrow.style.color = "var(--hx-text-primary)"
    arrow.style.backgroundColor = "#e5484d"
  }
  /*
   * `color-popover` (with `--tokens=demo`): the button's fill is bound to
   * Brand/Primary through its variable, and the shot presses the Fill well.
   * `-field` types the fill as a copy of Brand/Primary (the matches state) and
   * presses the token field; `-grid` (with `--tokens=palette`) remembers the
   * grid of swatches; `-drag` holds a drag in the area; `-oklch` paints the
   * fill in oklch. The presses wait for `openColor`, after the window's last
   * resize, because a resize closes the popover.
   */
  if (String(options.scene ?? "").startsWith("color-popover")) {
    fixture.target.style.setProperty("--hx-brand-primary", "#2f56c4")
    fixture.target.style.backgroundColor =
      options.scene === "color-popover-field" ? "#2f56c4"
      : options.scene === "color-popover-oklch" ? "oklch(0.62 0.21 259.8)"
      : "var(--hx-brand-primary)"
    if (options.scene === "color-popover-grid") localStorage.setItem("dezzi:color-token-view", "grid")
    else localStorage.removeItem("dezzi:color-token-view")
  }
  /*
   * `pad-spread`: the card spreads its two children (Auto spacing) on its
   * centre line and is selected, so the alignment pad marks its middle row.
   */
  if (options.scene === "pad-spread") {
    fixture.card.style.justifyContent = "space-between"
    options.select ??= "card"
  }
  /*
   * `box-model` (with `--tokens=demo`): the card is centred by auto margins,
   * 24px above (equal to spacing/lg), spacing/sm below through its variable,
   * and padded 16px 18px 0 (16 equal to spacing/md, 18 equal to none, 0 muted).
   * One picture holds every cell state but Mixed. `box-model-peek` also rests
   * the pointer on Left padding; `box-model-all` on the box's own ground. Those
   * two draw the canvas bands, so the page is in the picture with the panel.
   */
  const boxModel = String(options.scene ?? "").startsWith("box-model")
  if (boxModel) {
    fixture.card.style.setProperty("--hx-space-sm", "8px")
    // Longhands: a shorthand holding a var() leaves every longhand unread
    // (pending substitution), so no side could show bound or matching.
    fixture.card.style.margin = "24px auto"
    fixture.card.style.marginBottom = "var(--hx-space-sm)"
    fixture.card.style.padding = "16px 18px 0"
    options.select ??= "card"
  }
  /*
   * `simplify`: the three selections the simpler Design tab is judged on, in
   * one card. A paragraph in normal flow, a flex row of two buttons, and an
   * absolutely positioned badge pinned to the card's top right corner. Shoot
   * with `--states=simplifyText,simplifyStack,simplifyBadge --tab=Design`.
   * Two more for the readings a review caught: a `display: block` icon in the
   * card (W reads Hug, not Fill) and a note in a flex row left at
   * `align-items: normal` (no vertical align cell pressed while it stretches):
   * `--states=simplifyIcon,simplifyNote`.
   */
  if (options.scene === "simplify") {
    const add = (tag, style, text) => {
      const node = document.createElement(tag)
      node.setAttribute("style", style)
      if (text) node.textContent = text
      return node
    }
    const article = add("article", "position:relative;display:block;width:360px;margin-top:32px;padding:24px;background:#ffffff;border-radius:16px;box-shadow:0 8px 30px rgba(0,0,0,0.10)")
    const badge = add("span", "position:absolute;top:-8px;right:-8px;padding:2px 8px;border-radius:999px;background:#2f56c4;color:#ffffff;font-size:12px;font-weight:600;line-height:16px", "New")
    const title = add("h3", "margin:0;font-size:18px;font-weight:600;color:#0c1014", "Team plan")
    const text = add("p", "margin:8px 0 0;font-size:14px;line-height:20px;color:#5f6670", "Shared libraries, unlimited notes and an agent for every seat.")
    const stack = add("div", "display:flex;flex-direction:row;align-items:center;gap:8px;margin-top:16px;padding:8px;border-radius:12px;background:#f0f2f5")
    const primary = add("button", "padding:6px 12px;border:0;border-radius:8px;background:#2f56c4;color:#ffffff;font:inherit", "Start trial")
    const secondary = add("button", "padding:6px 12px;border:0;border-radius:8px;background:#ffffff;color:#0c1014;font:inherit", "Compare plans")
    stack.append(primary, secondary)
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg")
    for (const [name, value] of [["viewBox", "0 0 24 24"], ["width", "24"], ["height", "24"]]) icon.setAttribute(name, value)
    icon.setAttribute("style", "display:block;margin-top:16px;color:#2f56c4")
    icon.innerHTML = '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/>'
    const foot = add("div", "display:flex;gap:8px;margin-top:8px;font-size:12px;color:#5f6670")
    const note = add("span", "", "Billed yearly")
    foot.append(note, add("span", "", "Cancel any time"))
    article.append(badge, title, text, stack, icon, foot)
    fixture.root.append(article)
    Object.assign(fixture, {
      simplifyCard: article,
      simplifyBadge: badge,
      simplifyTitle: title,
      simplifyText: text,
      simplifyStack: stack,
      simplifyPrimary: primary,
      simplifySecondary: secondary,
      simplifyIcon: icon,
      simplifyFoot: foot,
      simplifyNote: note,
    })
  }
  if (options.scene === "rulers") {
    fixture.card.style.justifyContent = "space-between"
    options.select ??= "card"
  }

  const rail = document.createElement("div")
  rail.id = "harness-rail"
  rail.setAttribute("style", "display:flex;align-items:stretch;height:100vh;overflow:hidden")

  const stage = document.createElement("div")
  stage.id = "harness-stage"
  stage.setAttribute("style", "flex:1;min-width:0;overflow:auto;background:#f6f7f9")
  stage.append(fixture.root)

  // The same two nodes `shell/shell.ts` builds for the right panel, with the
  // same classes, so the width, the hairline and the tab-strip layout are the
  // shipped ones rather than something this file decided.
  const right = el("div", { class: "de-panel-body" })
  const rightPanel = el("aside", { class: "de-panel de-panel--right", "aria-label": "Inspector" }, [
    right,
  ])
  rightPanel.id = "harness-panel"
  rightPanel.setAttribute("data-de-theme", theme)

  rail.append(stage, rightPanel)
  document.body.append(rail)

  const bridge = buildBridge(fixture)
  const slots = {
    overlay: el("div", { class: "de-overlay-layer" }),
    toolbar: el("div", { class: "de-toolbar" }),
    left: el("div", { class: "de-panel-body" }),
    right,
  }
  const editor = createContext(bridge, slots)

  // Seeded BEFORE the inspector mounts, so the Changes tab is built with its
  // list already populated rather than repainted into by a later announce —
  // which is the state a screenshot should show and the one a count is read
  // from.
  let presses = []
  let pinBoard = null
  let spacing = null
  const drawing = String(options.scene ?? "").startsWith("pins-drawing")
  if (options.scene === "spacing-snap") {
    spacing = buildSpacingCard()
    stage.prepend(spacing.board)
    document.body.append(slots.overlay)
  } else if (boxModel) {
    document.body.append(slots.overlay)
  } else if (drawing) {
    pinBoard = buildPinBoard()
    stage.prepend(pinBoard.board)
    document.body.append(slots.overlay)
  } else if (options.scene === "pins" || options.scene === "pins-composer") {
    pinBoard = buildPinBoard()
    stage.prepend(pinBoard.board)
    document.body.append(slots.overlay)
    seedPins(pinBoard.pages)
  } else if (options.scene === "states") seedStates(fixture.target)
  else if (options.scene === "not-found") seedNotFound(fixture.target)
  else {
    const phase2 = options.scene ? seedPhase2(options.scene, fixture.target) : null
    if (phase2) presses = phase2
    else seedOutbox(fixture.target)
  }

  installInspector(editor)
  const rulers = options.scene === "rulers"
  if (rulers) {
    document.body.append(slots.overlay, slots.toolbar)
    installSelectionFrame(editor)
    installToolbar(editor)
    installRulers(editor)
    editor.setState({ rulers: true })
  }
  if (pinBoard) installAnnotations(editor)
  if (spacing || boxModel) installSpacingHandles(editor, createWriter())
  if (drawing) setMode("annotating")
  if (pinBoard && options.scene === "pins-composer") {
    // An agent attached, so a send can go and the composer shows its hint.
    noteMcpAgent()
    window.dispatchEvent(new CustomEvent("dezzi:annotation-compose", { detail: { element: pinBoard.pages.light.lede } }))
    const field = document.querySelector(".de-ann-composer-text")
    if (field) field.value = "Say who it is for: “Free for up to 3 people.”"
  }
  // `?select=` names a reference state; anything else gets the historical button.
  // A comma list selects several, the first as primary, the way shift-click does.
  const picks = String(options.select ?? "").split(",").map((key) => fixture[key]).filter(Boolean)
  editor.select(spacing?.card ?? picks[0] ?? fixture.target)
  for (const node of picks.slice(1)) editor.select(node, { additive: true })

  /**
   * Switch tabs the way a user does: by pressing the tab.
   *
   * The panes stay mounted when hidden (the code view's scroll position is the
   * reason), so reaching in and clearing `hidden` would show a pane that had
   * never been told to update — `activate()` in `panels/inspector/index.ts` is
   * what repaints the tab you switch TO, and only that one.
   */
  const showTab = (label) => {
    for (const tab of rightPanel.querySelectorAll(".de-tab")) {
      if ((tab.textContent ?? "").trim().toLowerCase() !== label.toLowerCase()) continue
      tab.click()
      return true
    }
    return false
  }

  /**
   * Open every collapsed disclosure in the visible pane.
   *
   * The Changes tab keeps Settings folded by default, which is right for the
   * product and useless for a screenshot: the switches, the swatch row and the
   * checkboxes are the half of the tab most in need of measuring, and folded
   * they report 0x0 like any hidden node. Pressed rather than un-hidden, for
   * the same reason `collapse()` presses: the open state lives in the module,
   * not in the attribute.
   */
  const expandAll = () => {
    const opened = []
    for (const toggle of rightPanel.querySelectorAll('[aria-expanded="false"]')) {
      if (toggle.closest("[hidden]")) continue
      toggle.click()
      opened.push((toggle.textContent ?? "").trim() || toggle.getAttribute("aria-label") || "?")
    }
    return opened
  }

  const applyTheme = (next) => {
    const value = next === "light" ? "light" : "dark"
    document.documentElement.setAttribute("data-de-theme", value)
    rightPanel.setAttribute("data-de-theme", value)
    // The rulers and the bar inherit the palette from <html>, which crossfades
    // for longer than the shot waits; stated on them, they are shot settled.
    if (rulers) for (const slot of [slots.overlay, slots.toolbar]) slot.setAttribute("data-de-theme", value)
    stage.style.background = value === "light" ? "#f6f7f9" : "#20242b"
    return value
  }

  // The editor's own writer, then every harness root that re-declares the
  // palette on itself (the panel, and the rulers' slots), as `.de-root` does.
  let accentId = null
  const applyAccent = (id) => {
    accentId = id
    applyEditorAccent(id)
    const value = document.documentElement.getAttribute("data-de-accent")
    for (const node of document.querySelectorAll("[data-dezzi][data-de-theme]")) {
      if (value) node.setAttribute("data-de-accent", value)
      else node.removeAttribute("data-de-accent")
    }
    return value
  }

  /** Tall enough that the whole panel is on screen with nothing scrolled off. */
  const contentHeight = () => {
    const strip = rightPanel.querySelector(".de-tabs")
    const pane = rightPanel.querySelector(".de-tabpanel:not([hidden])")
    const stripHeight = strip ? strip.getBoundingClientRect().height : 0
    const paneHeight = pane ? pane.scrollHeight : 0
    return Math.ceil(stripHeight + paneHeight) + 2
  }

  /**
   * A section's title, read off the header rather than off the fold button.
   *
   * The button holds no text: the chevron sits on the trailing edge now, so the
   * title is a `.de-section-title` span beside it and the button is an empty
   * layer under the whole bar. `aria-label` is the fallback because that is
   * where the button's accessible name went when its text left.
   */
  const titleOf = (toggle) =>
    (
      toggle.parentElement?.querySelector(".de-section-title")?.textContent ??
      toggle.getAttribute("aria-label") ??
      ""
    ).trim()

  /**
   * Folds sections by title, by pressing their own headers.
   *
   * A real click rather than a `hidden` flag: `section()` in `field.ts` keeps
   * collapse state in a panel-level Map and toggles the header's classes and
   * `aria-expanded` with it, so anything else would produce a folded body under
   * an unfolded header — a state the shipped panel cannot be in.
   */
  const collapse = (titles) => {
    const wanted = new Set(titles.map((title) => title.toLowerCase()))
    const folded = []
    for (const toggle of rightPanel.querySelectorAll(".de-section-toggle")) {
      const title = titleOf(toggle)
      if (!wanted.has(title.toLowerCase())) continue
      if (toggle.getAttribute("aria-expanded") === "true") toggle.click()
      folded.push(title)
    }
    return folded
  }

  /** A colour popover scene's press, and for `-drag` a drag held at 80%/20% of the area. */
  const openColor = async () => {
    const scene = String(options.scene ?? "")
    if (!scene.startsWith("color-popover")) return []
    const field = scene === "color-popover-field"
    rightPanel.querySelector(field ? '[data-de-field="design-system.fill-color"]' : '[data-de-field="fill.well"]')?.click()
    if (scene !== "color-popover-drag") return [field ? "fill token field" : "fill well"]
    const area = document.querySelector(".de-cpop-area")
    const box = area.getBoundingClientRect()
    const at = (type, x, y) =>
      area.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, pointerId: 1, clientX: box.left + box.width * x, clientY: box.top + box.height * y }))
    at("pointerdown", 0.3, 0.7)
    at("pointermove", 0.8, 0.2)
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 60)))
    return ["fill well", "a drag held at 80%/20%"]
  }

  /**
   * The scene's presses, once the Changes tab shows: open the log, arm Undo,
   * press Send, or open Send to as a list so the picture shows its options
   * (a native menu draws outside the page and never reaches a screenshot).
   */
  const afterShow = async () => {
    if (spacing) return holdSpacingDrag(spacing.card)
    if (rulers) return holdRulers(stage, rightPanel, fixture.card)
    const pane = rightPanel.querySelector("#de-tabpanel-annotations")
    const pause = () => new Promise((resolve) => setTimeout(resolve, 120))
    for (const press of presses) {
      await pause()
      if (press === "toggle") pane.querySelector(".de-run-toggle")?.click()
      if (press === "undo") pane.querySelector(".de-run-undo")?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }))
      if (press === "send") pane.querySelector(".de-ann-ctas .de-button--primary")?.click()
      if (press === "menu") {
        const menu = pane.querySelector(".de-ann-send-to select")
        if (menu) {
          menu.size = menu.options.length + 1
          menu.style.height = "auto"
        }
      }
    }
    await pause()
    return presses
  }

  return {
    panel: rightPanel,
    editor,
    afterShow,
    drawingPlan: drawing ? () => drawingPlan(pinBoard.pages, options.scene === "pins-drawing-saved") : null,
    // A theme switch states the theme on more roots; they take the accent too.
    applyTheme: (next) => {
      const value = applyTheme(next)
      if (accentId) applyAccent(accentId)
      return value
    },
    applyAccent,
    collapse,
    contentHeight,
    showTab,
    expandAll,
    openColor,
    inspectorWidth: tokens.size.inspectorWidth,
    sectionTitles: () => [...rightPanel.querySelectorAll(".de-section-toggle")].map(titleOf),
  }
}

/**
 * Every element in the panel, with its box and the computed values a Figma
 * comparison is settled by.
 *
 * Walks with `querySelectorAll("*")` rather than by section so nothing is
 * missed, keeps SVG nodes (the icon sizes are half the question), and records
 * the *used* values — `width`/`height` from `getComputedStyle` are resolved
 * pixels in Chromium, and `backgroundColor` has already had `color-mix()`
 * evaluated. Boxes are given twice: viewport-absolute, and relative to the
 * panel's own top-left, which is the frame a Figma artboard is measured in.
 */
export function measure(panel) {
  const origin = panel.getBoundingClientRect()
  const rows = []

  const path = (node) => {
    const steps = []
    for (let step = node; step && step !== panel; step = step.parentElement) {
      const parent = step.parentElement
      if (!parent) break
      steps.unshift([...parent.children].indexOf(step))
    }
    return steps
  }

  const record = (node) => {
    const box = node.getBoundingClientRect()
    const style = getComputedStyle(node)
    const own = [...node.childNodes]
      .filter((child) => child.nodeType === 3)
      .map((child) => (child.textContent ?? "").trim())
      .join(" ")
      .trim()

    rows.push({
      path: path(node),
      tag: node.tagName.toLowerCase(),
      /*
       * The hidden tab panes are walked too — they are real DOM and their
       * scroll position is the reason they stay mounted — but a node inside one
       * measures 0x0, which would read as a broken control rather than as an
       * off-screen one. Both flags are here so a consumer can filter rather
       * than guess from a zero.
       */
      visible: box.width > 0 && box.height > 0,
      within: {
        tool: within(node, ".de-tool"),
        mini: within(node, ".de-mini"),
        field: within(node, ".de-field"),
        segmented: within(node, ".de-segmented"),
        tab: within(node, ".de-tab"),
        sectionHeader: within(node, ".de-section-header"),
        hiddenPane: within(node, "[hidden]"),
      },
      classes: node.getAttribute("class") ? node.getAttribute("class").split(/\s+/) : [],
      // An inspector tab keeps its name in a .de-tab-label span, so its own
      // text is empty; the tab's whole text is its name.
      text: (own || (node.classList.contains("de-tab") ? (node.textContent ?? "").trim() : "")).slice(0, 60),
      attrs: {
        type: node.getAttribute("type"),
        role: node.getAttribute("role"),
        title: node.getAttribute("title"),
        ariaLabel: node.getAttribute("aria-label"),
        ariaPressed: node.getAttribute("aria-pressed"),
        ariaSelected: node.getAttribute("aria-selected"),
        ariaExpanded: node.getAttribute("aria-expanded"),
        disabled: node.hasAttribute("disabled") ? "" : null,
        hidden: node.hasAttribute("hidden") ? "" : null,
        placeholder: node.getAttribute("placeholder"),
        value: node.tagName === "INPUT" ? node.value : null,
        svgWidth: node.tagName.toLowerCase() === "svg" ? node.getAttribute("width") : null,
        svgHeight: node.tagName.toLowerCase() === "svg" ? node.getAttribute("height") : null,
        strokeWidth:
          node.tagName.toLowerCase() === "svg" ? node.getAttribute("stroke-width") : null,
      },
      box: {
        x: round(box.x),
        y: round(box.y),
        width: round(box.width),
        height: round(box.height),
      },
      panelBox: {
        x: round(box.x - origin.x),
        y: round(box.y - origin.y),
        width: round(box.width),
        height: round(box.height),
      },
      style: {
        display: style.display,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        fontFamily: style.fontFamily.slice(0, 80),
        lineHeight: style.lineHeight,
        letterSpacing: style.letterSpacing,
        color: style.color,
        backgroundColor: style.backgroundColor,
        opacity: style.opacity,
        borderRadius: style.borderRadius,
        /*
         * A radius does not say what CURVE is drawn in it.
         *
         * The chrome squircles every corner from one rule in `css/base.ts` and
         * opts its round things back out by name, so the failure to look for is
         * a superellipse sitting on a radius that means "circle" or "pill".
         * That is exactly how the switch track was caught: 28x16 at radius 16,
         * drawn as a rounded rectangle, with a true circle for a knob inside it.
         */
        cornerShape: style.getPropertyValue("corner-shape"),
        borderTopLeftRadius: style.borderTopLeftRadius,
        borderWidth: style.borderWidth,
        borderStyle: style.borderStyle,
        borderColor: style.borderColor,
        boxShadow: style.boxShadow === "none" ? "none" : style.boxShadow,
        padding: style.padding,
        paddingTop: style.paddingTop,
        paddingRight: style.paddingRight,
        paddingBottom: style.paddingBottom,
        paddingLeft: style.paddingLeft,
        margin: style.margin,
        gap: style.gap,
        rowGap: style.rowGap,
        columnGap: style.columnGap,
        width: style.width,
        height: style.height,
        minHeight: style.minHeight,
        gridTemplateColumns: style.gridTemplateColumns,
        alignItems: style.alignItems,
        justifyContent: style.justifyContent,
        textAlign: style.textAlign,
        overflow: style.overflow,
      },
    })
  }

  record(panel)
  for (const node of panel.querySelectorAll("*")) record(node)
  return { origin: { width: round(origin.width), height: round(origin.height) }, rows }
}

/** Is this node inside (or itself) a match for `selector`, within the panel? */
function within(node, selector) {
  return typeof node.closest === "function" && node.closest(selector) !== null
}

function round(value) {
  return Math.round(value * 100) / 100
}
