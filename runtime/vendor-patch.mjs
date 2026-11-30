/**
 * The `react-rewrite-cli@0.1.1` overlay patch.
 *
 * 23 exact-once splices, 13 pinned declarations, and one injected interaction
 * block. All of it is coupling to the pinned VENDOR BUILD, not to any host app,
 * so it ships as-is; the one value that used to encode a particular host — the
 * chrome selector — is read from config and templated in at patch time.
 *
 * What it no longer does: the vendor's hidden inspector sidebar used to get an
 * action menu ("Trigger action") and publish its width and offset as CSS
 * variables for a docked dev panel. The sidebar is hidden (src/core/css/base.ts)
 * and the shell owns the offset variable, so both were dead weight on every
 * page, and the width write raced the shell's.
 *
 * The patch is source text spliced into a minified bundle, so a selector cannot
 * be a runtime lookup: it is emitted as a `var` in the same block and every
 * reader closes over it. `requiredFragments` therefore asserts the accessor
 * NAMES, not the selector text, or the verifier would only ever pass for the
 * host that wrote it.
 */

function replaceOnce(source, needle, replacement, label) {
  const first = source.indexOf(needle)
  if (first === -1 || source.indexOf(needle, first + needle.length) !== -1) {
    throw new Error(`Unable to apply React Rewrite ${label} patch`)
  }

  // Spliced by index, not `String.replace`: a string replacement expands `$&`,
  // `` $` `` and `$'`, and the replacement carries selectors from host config
  // and companion manifests, where a `$&` pasted the needle into the bundle.
  return source.slice(0, first) + replacement + source.slice(first + needle.length)
}

function buildInteractionPatch(config) {
  const s = JSON.stringify

  return [
    `var designLayerChromeSelector=${s(config.chrome.trustedSelector)};`,
    // `Element.closest("")` throws SyntaxError, so a host that declares no dev
    // chrome must short-circuit rather than call it.
    'function designLayerElementIsTrustedChrome(e){return e instanceof Element&&(e.id==="react-rewrite-root"||!!designLayerChromeSelector&&!!e.closest(designLayerChromeSelector))}',
    // Only the members src/core/bridge.ts types and reads. The store is the
    // vendor's own namespace object: the editor mirrors its tool into it once.
    'function designLayerInstallBridge(){if(window.__DESIGNLAYER_BRIDGE__)return;window.__DESIGNLAYER_BRIDGE__={version:1,send:Ae,subscribe:ie,discoverFile:at,elementInfo:function(e){try{return Yl(e)}catch{return null}},elementSourceAsync:function(e){return Promise.resolve().then(function(){return zu(e)}).catch(function(){return null})},refreshGeometry:ot,toast:V,store:jo}}',
    'function designLayerEventIsInsideTrustedChrome(e){return e.composedPath().some(designLayerElementIsTrustedChrome)}',
    'function designLayerBlockPointerAction(e){rt&&!Je()&&!designLayerEventIsInsideTrustedChrome(e)&&(e.stopPropagation(),e.stopImmediatePropagation())}',
    'function designLayerBlockReleaseAction(e){rt&&!Je()&&!designLayerEventIsInsideTrustedChrome(e)&&(e.stopPropagation(),e.stopImmediatePropagation())}',
    'function pr(e){rt&&!Je()&&!designLayerEventIsInsideTrustedChrome(e)&&(e.preventDefault(),e.stopPropagation(),e.stopImmediatePropagation())}',
  ].join("")
}

/**
 * The bridge closes over minified vendor internals by name. `replaceOnce` only
 * proves the *call sites* we splice into still exist — a bundler bump that
 * renames `Yl` to `Zm` would patch cleanly and then throw ReferenceError on the
 * first selection. So pin every borrowed name to its declaration, and every
 * store method the typed `RewriteStore` promises to its property definition.
 *
 * Each fragment must appear exactly once: a rename makes it appear zero times,
 * and a refactor that duplicates it means the name no longer identifies one
 * thing. Both are compatibility breaks worth stopping on.
 */
const BORROWED_DECLARATIONS = [
  // The store namespace object the bridge hands over as `store`.
  "jo,{addAnnotation:",
  // Functions the bridge exposes directly.
  ...[
    "Ae", // send
    "ie", // subscribe
    "at", // discoverFile
    "Yl", // elementInfo
    // elementSourceAsync — the element-taking async twin of `Yl`. React 19.2
    // removed `fiber._debugSource`, so the synchronous walk `Yl` performs
    // returns an empty `filePath` for every node in this app; this one reads
    // the owner stack and symbolicates it through the chunk's sourcemap, which
    // is the only route to a real file under React 19.
    "zu",
    "ot", // refreshGeometry
    "V", // toast
  ].map((name) => `function ${name}(`),
  // Functions the injected interaction guards call.
  ...["Je", "cr", "dr", "ur"].map((name) => `function ${name}(`),
  // The one store method `RewriteStore` declares, as defined on the store object.
  "setActiveTool:",
]

function assertBorrowedInternals(source) {
  for (const fragment of BORROWED_DECLARATIONS) {
    const first = source.indexOf(fragment)
    if (first === -1) {
      throw new Error(
        `React Rewrite bundle no longer declares an internal the bridge borrows: ${fragment}`
      )
    }
    if (source.indexOf(fragment, first + fragment.length) !== -1) {
      throw new Error(
        `React Rewrite internal is no longer unique, so the bridge cannot rely on it: ${fragment}`
      )
    }
  }
}

export function patchOverlay(source, config) {
  assertBorrowedInternals(source)

  // React Rewrite's native selection canvas interpolates hover/selection
  // geometry in `bs()` on requestAnimationFrame. Our first-party canvas owns
  // all visible selection chrome, so leaving that painter alive produces a
  // second, animated highlight underneath it. Keep the vendor's geometry state
  // current for its hit-testing internals, clear any old pixels, and never
  // schedule its painter.
  source = replaceOnce(
    source,
    "function qe(){Yt===null&&(Yt=requestAnimationFrame(bs))}",
    "function qe(){for(let e of [se,j,...G])e&&(e.current={...e.target},e.opacity=e.targetOpacity);P&&oe&&P.clearRect(0,0,oe.width,oe.height)}",
    "native selection painter suppression"
  )

  // The vendor's hover, the same story one step earlier. Every pointer move
  // over the app hit-tested the point, read the element's rect and its
  // computed `border-radius` — a forced style recalc — to aim a hover box that
  // only the painter above would ever draw. That box (`se`) feeds nothing but
  // that painter: the resize handles and the selection's own geometry read
  // `j` and `G`. Our canvas draws the hover outline from its own hit test.
  source = replaceOnce(
    source,
    "let o=Gl(e.clientX,e.clientY);if(!o||!Ct(o)){Po(null);return}let n=o.getBoundingClientRect(),r=parseFloat(getComputedStyle(o).borderRadius)||4;Po(n,r+2)",
    "",
    "native hover tracking"
  )

  // The vendor's own move drag, off. It ran on the same gesture as ours: a
  // press on the selected element armed it ("pending-move"), and past 4px it
  // captured the element's transform as its starting point — by then
  // `canvas/transform.ts` (3px) had already written one — and wrote
  // `translate(dx, dy)` in front of it on every move after ours. The element
  // landed 6px past the pointer, and after an Apply its inline transform stayed
  // on top of the class the source now carried, doubling the offset. The drag
  // is ours. Armed, the vendor's now waits for the release, which already ends
  // "pending-move" with nothing to do. (Its resume-on-press path needed a move
  // in the vendor's store; nothing fills that store any more, so it is left
  // alone rather than spliced.)
  source = replaceOnce(
    source,
    'if(pe==="pending-move"&&I){let t=Math.abs(e.clientX-I.x),o=Math.abs(e.clientY-I.y);(t>4||o>4)&&(Be&&ta(I.x,I.y,Be)?(pe="move-drag",na(e.clientX,e.clientY)):pe="marquee");return}',
    'if(pe==="pending-move"&&I)return;',
    "native move drag"
  )

  source = replaceOnce(
    source,
    'rt=!0,document.addEventListener("mousedown",cr,!0),document.addEventListener("mousemove",dr,!0),document.addEventListener("mouseup",ur,!0)',
    'rt=!0,document.addEventListener("pointerdown",designLayerBlockPointerAction,!0),document.addEventListener("pointerup",designLayerBlockReleaseAction,!0),document.addEventListener("mousedown",cr,!0),document.addEventListener("mousemove",dr,!0),document.addEventListener("mouseup",ur,!0),document.addEventListener("mouseup",designLayerBlockReleaseAction,!0)',
    "pointer guard"
  )
  source = replaceOnce(
    source,
    'function Xl(){rt=!1,document.removeEventListener("mousedown",cr,!0)',
    'function Xl(){rt=!1,document.removeEventListener("pointerdown",designLayerBlockPointerAction,!0),document.removeEventListener("pointerup",designLayerBlockReleaseAction,!0),document.removeEventListener("mouseup",designLayerBlockReleaseAction,!0),document.removeEventListener("mousedown",cr,!0)',
    "pointer guard cleanup"
  )
  source = replaceOnce(
    source,
    'function pr(e){rt&&(Je()||e.metaKey||e.ctrlKey||e.preventDefault())}',
    buildInteractionPatch(config),
    "interaction guard"
  )
  source = replaceOnce(
    source,
    'e.composedPath().some(r=>r instanceof HTMLElement&&r.id==="react-rewrite-root")',
    "designLayerEventIsInsideTrustedChrome(e)",
    "selection mousedown trusted chrome"
  )
  source = replaceOnce(
    source,
    "if(rt&&!Je()&&!Ko()){",
    "if(rt&&!Je()&&!Ko()&&!designLayerEventIsInsideTrustedChrome(e)){",
    "selection mousemove trusted chrome"
  )
  source = replaceOnce(
    source,
    "function ur(e){if(!rt||Je()||Ko())return;",
    "function ur(e){if(!rt||Je()||Ko()||designLayerEventIsInsideTrustedChrome(e))return;",
    "selection mouseup trusted chrome"
  )
  source = replaceOnce(
    source,
    'e.closest("#react-rewrite-root")||e instanceof HTMLElement&&e.hasAttribute("data-react-rewrite-interaction")',
    'designLayerElementIsTrustedChrome(e)||e instanceof HTMLElement&&e.hasAttribute("data-react-rewrite-interaction")',
    "selection target trusted chrome"
  )
  source = replaceOnce(
    source,
    "function al(e){H&&Lt();",
    'function al(e){if(designLayerEventIsInsideTrustedChrome(e))return;rt&&(e.preventDefault(),e.stopPropagation(),e.stopImmediatePropagation()),H&&Lt();',
    "double-click guard"
  )
  source = replaceOnce(
    source,
    '!o.closest("#react-rewrite-root")?t=o:t=Pt(e.clientX,e.clientY)',
    "!designLayerElementIsTrustedChrome(o)?t=o:t=Pt(e.clientX,e.clientY)",
    "text target trusted chrome"
  )
  source = replaceOnce(
    source,
    'if((t instanceof HTMLElement?t:null)?.closest("#react-rewrite-root")){Lt();return}',
    "if(designLayerElementIsTrustedChrome(t)){Lt();return}",
    "text mousedown trusted chrome"
  )
  source = replaceOnce(
    source,
    '!t.closest("#react-rewrite-root")?t:Pt(e.clientX,e.clientY)',
    "!designLayerElementIsTrustedChrome(t)?t:Pt(e.clientX,e.clientY)",
    "text next target trusted chrome"
  )
  source = replaceOnce(
    source,
    'e.target?.closest?.("#react-rewrite-root")||Js(e)',
    "designLayerElementIsTrustedChrome(e.target)||Js(e)",
    "zoom shortcut trusted chrome"
  )
  source = replaceOnce(
    source,
    '!i.closest("#react-rewrite-root")&&!i.hasAttribute("data-react-rewrite-interaction")',
    '!designLayerElementIsTrustedChrome(i)&&!i.hasAttribute("data-react-rewrite-interaction")',
    "hit testing trusted chrome"
  )
  source = replaceOnce(
    source,
    'if(d.closest("#react-rewrite-root"))continue;',
    "if(designLayerElementIsTrustedChrome(d))continue;",
    "sibling scan trusted chrome"
  )
  /*
   * The component-frame describer, remembered per component.
   *
   * Resolving an element's source walks its owner chain, and for each component
   * on it the vendor re-derives a stack frame the way React's own
   * `describeNativeComponentFrame` does: by CALLING the component under a
   * throwing dispatcher. React caches that answer per function; the vendor's
   * copy does not, so every selection re-ran the body of every component above
   * it — a page component rendering three hundred cards built three hundred
   * elements per click to learn one line number. The answer depends on the
   * function alone (React keys its cache the same way), so it is kept in a
   * WeakMap: a component replaced by a hot update is a new key, and the old
   * entry goes with the old function. A re-entrant call answers empty and is
   * never stored.
   *
   * Two splices around the one function, because these names are assigned
   * rather than declared here: the describer is wrapped in place, and the
   * cache lives in the wrapper's own scope rather than as a new binding.
   */
  source = replaceOnce(
    source,
    'ni=!1,oi=(e,t)=>{if(!e||ni)return"";',
    'ni=!1,oi=(()=>{let designLayerFrames=new WeakMap,designLayerFrame=(e,t)=>{if(!e||ni)return"";',
    "component frame cache (open)"
  )
  source = replaceOnce(
    source,
    'let a=e?ae(e):"";return a?Ue(a):""},od=(e,t)=>{',
    'let a=e?ae(e):"";return a?Ue(a):""};return(e,t)=>{if(!e||ni)return designLayerFrame(e,t);let c=designLayerFrames.get(e);return c===void 0&&(c=designLayerFrame(e,t),designLayerFrames.set(e,c)),c}})(),od=(e,t)=>{',
    "component frame cache (close)"
  )
  // Install the bridge after the vendor overlay finishes booting, so every
  // lazily-initialized module it exposes is populated before we read it.
  source = replaceOnce(
    source,
    "function vc(){try{lp(),ap()}",
    "function vc(){try{lp(),ap(),designLayerInstallBridge()}",
    "bridge install"
  )
  /*
   * No stack trace while the overlay evaluates.
   *
   * bippy assigns `Oc=Error()` when its module initializes — during the
   * overlay's own evaluation, ahead of the app's modules — and never reads it.
   * Constructing an Error records a stack trace, and with DevTools attached
   * (any automation, the perf harness included) that trace carries line and
   * column numbers for every frame, the overlay's top-level code among them.
   * V8 compiles a script without source positions and recovers them by parsing
   * the function again, and the top-level function here is the whole ~1.4MB
   * script: about 9ms re-parsed, on every load that had no code cache yet,
   * while the app's own modules wait behind it.
   */
  source = replaceOnce(source, ",Oc=Error()})", ",Oc=null})", "unused stack trace")
  /*
   * The vendor boots when the editor asks, not on `DOMContentLoaded`.
   *
   * Its boot builds a hidden UI, opens the socket and observes `<body>`, and
   * on `DOMContentLoaded` all of that ran ahead of a client-rendered app's
   * first render task — 3-4ms of the app's first paint, for an engine nothing
   * reads until the editor mounts. `whenBridgeReady` (src/core/bridge.ts) calls
   * this once the host has claimed the page. Once only: `vc` is not
   * idempotent, its error listeners would register twice. The overlay itself
   * still evaluates where it did, ahead of the app's modules, because the
   * DevTools hook it installs has to be in place before React loads.
   */
  source = replaceOnce(
    source,
    'document.readyState==="loading"?document.addEventListener("DOMContentLoaded",vc):vc();',
    "window.__DESIGNLAYER_VENDOR_BOOT__=function(){window.__DESIGNLAYER_VENDOR_BOOT__=void 0,vc()};",
    "deferred boot"
  )
  /*
   * The vendor boots in a frame too.
   *
   * Its boot returns at once when `window !== window.top`, and the Mac app's
   * desk frames every editor, so there the engine never started: no socket
   * (no edit reached the source) and no double-click handler (a text
   * layer could not be edited). The frames it was keeping out — board frames
   * and frames the host app makes — never get this far: `guardBoardFrames`
   * skips the whole overlay in any frame whose parent is same-origin.
   */
  source = replaceOnce(
    source,
    "function lp(){if(window!==window.top)return;",
    "function lp(){",
    "boot in a cross-origin frame"
  )

  const requiredFragments = [
    "designLayerElementIsTrustedChrome",
    // The accessor name, not the selector text: the text is per-host.
    "designLayerChromeSelector=",
    "window.__DESIGNLAYER_BRIDGE__",
    "designLayerInstallBridge()",
    "window.__DESIGNLAYER_VENDOR_BOOT__=function(){",
    // Without this accessor every note loses its file on React 19, and the
    // failure is invisible: the preview still paints, the agent just gets no
    // source to edit. A vendor upgrade that renames the async resolver has to
    // fail here rather than degrade into that.
    "elementSourceAsync:function(e){return Promise.resolve().then(function(){return zu(e)})",
    "function qe(){for(let e of [se,j,...G])",
  ]
  for (const fragment of requiredFragments) {
    if (!source.includes(fragment)) {
      throw new Error(
        `React Rewrite patched overlay is missing required fragment: ${fragment}`
      )
    }
  }

  return source
}
