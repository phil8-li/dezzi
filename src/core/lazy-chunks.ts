/**
 * Typed lazy chunk loader for off-first-paint surfaces.
 *
 * In direct TypeScript / JSDOM unit tests (built without `build.mjs`'s
 * `lazyChunksPlugin`), every chunk resolves synchronously from its static
 * import so every existing test runs with zero network mocks or async changes.
 *
 * In production (`dist/dezzi.js` built by `build.mjs`), `lazyChunksPlugin`
 * swaps this file's body via `onLoad` to dynamic `import()` against
 * `window.__DEZZI_CHUNKS__` (versioned Brotli-11 ESM modules under
 * `/__dezzi/chunks/<name>.js?v=...`), keeping all 13 chunks out of the initial
 * chrome bundle.
 */

import * as avatar from "./avatar"
import * as board from "../board"
import * as options from "../panels/controls"
import * as designSystem from "../panels/inspector/tab-design-system"
import * as actions from "../panels/inspector/tab-annotations"
import * as annotationsCanvas from "../annotations/canvas"
import * as find from "../shell/find"
import * as toolbarStories from "../shell/toolbar-stories"
import * as appChooser from "../panels/app-chooser"
import * as lintMarkers from "../lint/markers"
import * as layerMenu from "../canvas/layer-menu"
import * as inspectorSections from "../panels/inspector/sections-bundle"
import * as shortcutsCss from "./css/shortcuts"

export interface LazyChunkMap {
  avatar: typeof avatar
  board: typeof board
  options: typeof options
  designSystem: typeof designSystem
  actions: typeof actions
  annotationsCanvas: typeof annotationsCanvas
  find: typeof find
  toolbarStories: typeof toolbarStories
  appChooser: typeof appChooser
  lintMarkers: typeof lintMarkers
  layerMenu: typeof layerMenu
  inspectorSections: typeof inspectorSections
  shortcutsCss: typeof shortcutsCss
}

export type LazyChunkName = keyof LazyChunkMap

const SYNC_CHUNKS: LazyChunkMap = {
  avatar,
  board,
  options,
  designSystem,
  actions,
  annotationsCanvas,
  find,
  toolbarStories,
  appChooser,
  lintMarkers,
  layerMenu,
  inspectorSections,
  shortcutsCss,
}

export function getChunkSync<K extends LazyChunkName>(name: K): LazyChunkMap[K] | null {
  return SYNC_CHUNKS[name]
}

export function loadChunk<K extends LazyChunkName>(name: K): Promise<LazyChunkMap[K]> {
  return Promise.resolve(SYNC_CHUNKS[name])
}

export function preloadChunk<K extends LazyChunkName>(name: K): void {
  void loadChunk(name)
}
