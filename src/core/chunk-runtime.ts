/**
 * Shared module registry for lazy ESM chunks.
 *
 * In unit tests and direct `tsc` builds this is a no-op because `lazy-chunks.ts`
 * imports every surface synchronously in one module graph. In `build.mjs`
 * production builds (`dist/dezzi.js`), an esbuild `onLoad` hook populates
 * `globalThis.__DEZZI_SHARED__` with the exact live module namespaces from
 * `dist/dezzi.js` so `dist/chunks/*.js` share every singleton with zero
 * code duplication.
 */

export function installChunkRuntime(): void {}
