/**
 * Where a stopped tab's app went: the desk's answer to "the dev server is not
 * on its port any more, is it on another one?"
 *
 * A tab keeps its app as "<project folder>|<app port>". Change the port in the
 * project's dev script, start it again, and the tab still points at the old
 * port, where nothing answers, and asks the person to start an app that is
 * already running. This module decides, from the apps that answer now, whether
 * one of them is that tab's app on a new port. It reads nothing and asks
 * nothing: the caller hands it resolved folders and package names
 * (desktop/mac/editor-start.mjs), so a case can state every input.
 *
 * Three tiers, by how sure the match is:
 *
 *   strong  the tab's own folder answers on exactly one port other than the
 *           tab's that is not some other app of that folder. A folder can run
 *           a front end and a server, or Storybook, side by side, so a port of
 *           the folder that another tab holds, or that Dezzi remembers
 *           as an app of its own (`known`), is that other app and is left out.
 *           Two such ports left is no match: the tab cannot tell which.
 *   medium  the tab's folder is gone from disk (it was renamed or moved), and
 *           its package name, as remembered for the tab's app, names exactly
 *           one stale tab and exactly one new app: one on another port, in a
 *           folder that no tab holds and Dezzi has never recorded. A
 *           folder Dezzi already knows is another checkout, and while
 *           the tab's folder is still on disk any other folder is one too.
 *   weak    a package name in common and nothing more. Never acted on: copies
 *           of one template share a package name, and following one would put
 *           this tab's edits into another copy's source.
 *
 * Only strong and medium are `automatic`. When in doubt there is no match:
 * two candidates in one tier is `none` or `weak`, never a guess.
 *
 * The idea of a tiered matcher comes from Design Canvas's port rebinding; the
 * rules and the code here are Dezzi's own.
 */

const validPort = (port) => Number.isInteger(port) && port > 0 && port < 65536
const keyOf = (folder, port) => `${folder}|${port}`
const keysOf = (list) =>
  new Set(list.filter((t) => t && typeof t.folder === "string" && t.folder && validPort(t.port)).map((t) => keyOf(t.folder, t.port)))

/**
 * `tab`: `{ folder, port, packageName, folderExists }` — the stopped tab's app,
 * its folder resolved (a real path), its package name (remembered for the app,
 * else read from the folder; null when neither says), and whether the folder
 * is still on disk.
 *
 * `candidates`: the apps that answer now, `{ folder, port, packageName }` each,
 * folder resolved or null when the scan could not name it.
 *
 * `tabs`: every app the desk's tabs hold, in every window, the stopped tab's
 * own included, `{ folder, port, packageName }` each, folders resolved.
 *
 * `known`: every app Dezzi has a record of (Home's remembered apps, the
 * remembered editor ports), `{ folder, port }` each, folders resolved. The
 * tab's own app may be among them.
 *
 * Returns `{ tier, automatic, folder?, port? }`: `folder` and `port` name the
 * app the tab should hold now, for every tier but `none`.
 */
export function matchMovedApp({ tab, candidates = [], tabs = [], known = [] } = {}) {
  const none = { tier: "none", automatic: false }
  if (!tab || typeof tab.folder !== "string" || !tab.folder || !validPort(tab.port)) return none
  const own = keyOf(tab.folder, tab.port)
  const live = dedupe(candidates.filter((c) => c && validPort(c.port) && c.port !== tab.port))
  const held = keysOf(tabs)
  const recorded = keysOf(known)
  held.delete(own)
  recorded.delete(own)
  // Another app's port: a tab holds it, or Dezzi knows it as an app of its own.
  const otherApp = (c) => Boolean(c.folder) && (held.has(keyOf(c.folder, c.port)) || recorded.has(keyOf(c.folder, c.port)))

  const sameFolder = live.filter((c) => c.folder === tab.folder && !otherApp(c))
  if (sameFolder.length === 1) return { tier: "strong", automatic: true, folder: tab.folder, port: sameFolder[0].port }
  if (sameFolder.length > 1) return none

  const name = typeof tab.packageName === "string" && tab.packageName ? tab.packageName : null
  if (!name) return none
  // The folder's own other apps are not this app under another name either.
  const named = live.filter((c) => c.packageName === name && c.folder !== tab.folder && !otherApp(c))
  if (named.length === 0) return none
  const weak = { tier: "weak", automatic: false, folder: named[0].folder || null, port: named[0].port }
  if (tab.folderExists !== false) return weak

  const knownFolders = new Set([
    ...known.filter((k) => k && typeof k.folder === "string").map((k) => k.folder),
    ...tabs.filter((t) => t && typeof t.folder === "string" && t.folder !== tab.folder).map((t) => t.folder),
  ])
  const running = keysOf(candidates)
  const stale = new Set([...keysOf([...tabs, tab].filter((t) => t && t.packageName === name))].filter((key) => !running.has(key)))
  const fresh = named.filter((c) => c.folder && !knownFolders.has(c.folder))
  if (stale.size === 1 && fresh.length === 1) return { tier: "medium", automatic: true, folder: fresh[0].folder, port: fresh[0].port }
  return weak
}

// One server can be listed twice (once per loopback name); it is one app.
function dedupe(list) {
  const seen = new Map()
  for (const item of list) {
    const key = keyOf(item.folder ?? "", item.port)
    if (!seen.has(key)) seen.set(key, item)
  }
  return [...seen.values()]
}
