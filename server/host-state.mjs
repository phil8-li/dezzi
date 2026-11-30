/**
 * What this editor's page last said about itself: the page it is on and what
 * is selected, for a coding agent that asks (`get_selection` in
 * `server/mcp-app.mjs`).
 *
 * The page reports, and the server only remembers. An agent's question
 * arrives at the MCP endpoint, which is usually another process (the start
 * screen serves it for every editor), and nothing on this side can reach into
 * a browser tab to ask what is selected in it. So the page says so when the
 * selection changes, in words it has already written for the brief, and the
 * endpoint reads the last report over this editor's own routes.
 *
 * In memory, one report, replaced whole. A report is about a document that is
 * open right now: the page clears it when it goes, and a restart forgets it,
 * which is right — an element selected before a reload is not selected after.
 */

/** A selection described at Forensic detail runs to a few kilobytes; this is far past one. */
const MAX_SELECTION = 16 * 1024

const cut = (value, limit) => (typeof value === "string" ? value.slice(0, limit) : "")
const count = (value) => (Number.isInteger(value) && value > 0 ? Math.min(value, 100_000) : 0)

export function createHostState({ now = Date.now } = {}) {
  let state = null

  return {
    /** The last report, or null when no page is open here. */
    read() {
      return state
    },

    /**
     * Takes one report from the page. `{ closed: true }` is the page leaving.
     * Every field is cut to size and typed here, because the caller is a page
     * that also runs somebody else's app.
     */
    write(report) {
      if (!report || typeof report !== "object" || report.closed === true) {
        state = null
        return state
      }
      state = {
        updatedAt: now(),
        // The app's own address for the page, the one the designer knows.
        url: cut(report.url, 2048),
        path: cut(report.path, 2048),
        title: cut(report.title, 200),
        selected: count(report.selected),
        selection: cut(report.selection, MAX_SELECTION) || null,
        notes: count(report.notes),
        edits: count(report.edits),
        // The agent whose panel frames this page, when one does.
        host: cut(report.host, 80) || null,
      }
      return state
    },
  }
}
