/**
 * The overlay patch (`runtime/vendor-patch.mjs`) after its dead splices went.
 *
 * The vendor's hidden inspector sidebar used to get an action menu ("Trigger
 * action") and publish its own width and offset as CSS variables for a docked
 * dev panel; the shell owns that offset, so the vendor's write raced it. Both
 * are gone. What stays is pinned here: the three splices that keep the vendor's
 * own painter, hover and move drag off, and the bridge the editor reads.
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"

import { PACKAGE_DIR, vendorOverlayPath } from "./host.mjs"

const { patchOverlay } = await import(path.join(PACKAGE_DIR, "runtime/vendor-patch.mjs"))
const { resolveConfig } = await import(path.join(PACKAGE_DIR, "config.mjs"))

const vendor = fs.readFileSync(vendorOverlayPath(), "utf8")
const config = resolveConfig({}, { cwd: PACKAGE_DIR })
const patched = patchOverlay(vendor, config)

let passed = 0
let failed = 0
async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

await check("the patched overlay has no vendor action menu and publishes no docked-panel width", () => {
  for (const gone of [
    "Trigger action",
    "prop-sidebar-action-menu",
    "designLayerTriggerSelectedAction",
    "designLayerPublishInspectorState",
    "designLayerCleanupCoexistence",
    "designLayerLevaPanel",
    "--designlayer-docked-panel-width",
    "--designlayer-docked-panel-offset",
    "react-rewrite-inspector-open",
  ]) {
    assert.ok(!patched.includes(gone), `still in the patched overlay: ${gone}`)
  }
  // The vendor's own sidebar code is left as the vendor wrote it.
  assert.ok(patched.includes("i.appendChild(a),i.appendChild(u),n.appendChild(i)"))
  assert.ok(patched.includes('function _(){M&&(M=!1,n.classList.remove("visible"))}'))
  assert.ok(patched.includes("Ri(o)&&ta(e.clientX,e.clientY,o)"), "the move-resume press is the vendor's again")
})

await check("a host's docked-panel config no longer reaches the patch", () => {
  const custom = resolveConfig(
    { chrome: { dockedPanel: { offsetVar: "--my-panel-offset", widthVar: "--my-panel-width", selector: "[data-panel]" } } },
    { cwd: PACKAGE_DIR }
  )
  const text = patchOverlay(vendor, custom)
  assert.ok(!text.includes("--my-panel-offset"))
  assert.ok(!text.includes("--my-panel-width"))
  assert.ok(!text.includes("[data-panel]"))
})

await check("a host config that still sets removed dockedPanel keys gets one line naming them", () => {
  const lines = []
  const warn = console.warn
  console.warn = (line) => lines.push(String(line))
  let custom
  let plain
  try {
    custom = resolveConfig(
      { chrome: { dockedPanel: { offsetVar: "--my-panel-offset", widthVar: "--my-panel-width", minWidth: 300 } } },
      { cwd: PACKAGE_DIR }
    )
    plain = resolveConfig({ chrome: { dockedPanel: { offsetVar: "--my-panel-offset" } } }, { cwd: PACKAGE_DIR })
  } finally {
    console.warn = warn
  }
  const docked = lines.filter((line) => line.includes("dockedPanel"))
  assert.deepEqual(docked, ["[designlayer] chrome.dockedPanel reads only offsetVar now; ignored widthVar, minWidth"])
  assert.deepEqual({ ...custom.chrome.dockedPanel }, { offsetVar: "--my-panel-offset" })
  assert.deepEqual({ ...plain.chrome.dockedPanel }, { offsetVar: "--my-panel-offset" })
})

await check("the patch keeps splices 1-3 (painter, hover, move drag)", () => {
  assert.ok(patched.includes("function qe(){for(let e of [se,j,...G])"), "splice 1")
  assert.ok(!patched.includes("function qe(){Yt===null&&(Yt=requestAnimationFrame(bs))}"), "splice 1")
  assert.ok(
    !patched.includes("let o=Gl(e.clientX,e.clientY);if(!o||!Ct(o)){Po(null);return}"),
    "splice 2: the vendor's hover tracking is still there"
  )
  assert.ok(patched.includes('if(pe==="pending-move"&&I)return;'), "splice 3")
})

await check("the patch keeps the bridge with exactly the members the editor reads", () => {
  const install = /function designLayerInstallBridge\(\)\{[^]*?window\.__DESIGNLAYER_BRIDGE__=\{([^]*?)\}\}function /.exec(patched)
  assert.ok(install, "no bridge install in the patched overlay")
  assert.ok(patched.includes("function vc(){try{lp(),ap(),designLayerInstallBridge()}"))
  const members = [...install[1].matchAll(/(?:^|,)([A-Za-z]+):/g)].map((match) => match[1])
  assert.deepEqual(members, [
    "version",
    "send",
    "subscribe",
    "discoverFile",
    "elementInfo",
    "elementSourceAsync",
    "refreshGeometry",
    "toast",
    "store",
  ])
  // Every member `RewriteBridge` declares is installed.
  const typed = fs.readFileSync(path.join(PACKAGE_DIR, "src/core/bridge.ts"), "utf8")
  const iface = /export interface RewriteBridge \{([^]*?)\n\}/.exec(typed)[1]
  for (const [, name] of iface.matchAll(/^ {2}([a-zA-Z]+)\??\(/gm)) {
    assert.ok(members.includes(name), `RewriteBridge.${name} is not installed`)
  }
  assert.ok(members.includes("store"))
})

await check("the trusted-chrome guards and the click shield stay", () => {
  for (const kept of [
    "designLayerElementIsTrustedChrome",
    "designLayerEventIsInsideTrustedChrome(e)",
    'document.addEventListener("pointerdown",designLayerBlockPointerAction,!0)',
    'document.removeEventListener("pointerdown",designLayerBlockPointerAction,!0)',
    "window.__DESIGNLAYER_VENDOR_BOOT__=function(){",
    "function lp(){let e=window.__REACT_REWRITE_WS_PORT__;",
  ]) {
    assert.ok(patched.includes(kept), `missing from the patched overlay: ${kept}`)
  }
})

await check("a renamed borrowed internal still fails the patch loudly", () => {
  const renamed = vendor.replace("function ot(", "function oq(")
  assert.notEqual(renamed, vendor)
  assert.throws(() => patchOverlay(renamed, config), /no longer declares an internal the bridge borrows: function ot\(/)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
