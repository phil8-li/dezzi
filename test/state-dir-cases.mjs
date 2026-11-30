/**
 * The machine's state folder (runtime/state-dir.mjs) keeps the designer's
 * briefs, notes and pages from other accounts: under the state root a write is
 * 0600 in 0700 folders and the root is 0700, while a file written elsewhere
 * (a component's source, rewritten by a control default) keeps the umask's mode
 * (security review, finding 8).
 *
 * Usage: node test/state-dir-cases.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "designlayer-state-dir-")))
process.env.HOME = path.join(tmp, "home")
fs.mkdirSync(process.env.HOME)

const { stateRoot, writeFileAtomic, writeFileAtomicAsync } = await import("../runtime/state-dir.mjs")

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.stack ?? error.message}`)
  }
}

const mode = (file) => fs.statSync(file).mode & 0o777
const previousUmask = process.umask(0o022)

await check("a file under the state root is 0600, its new folder 0700, and the root 0700 (security F8)", async () => {
  // A root that already exists, as on every machine that ran an older version.
  fs.mkdirSync(stateRoot(), { recursive: true, mode: 0o755 })
  fs.chmodSync(stateRoot(), 0o755)
  const file = path.join(stateRoot(), "storage", "abc.json")
  writeFileAtomic(file, "{}\n")
  assert.equal(mode(file), 0o600)
  assert.equal(mode(path.dirname(file)), 0o700)
  assert.equal(mode(stateRoot()), 0o700)
  const later = path.join(stateRoot(), "pages", "x.json")
  await writeFileAtomicAsync(later, "{}\n")
  assert.equal(mode(later), 0o600)
  assert.equal(mode(path.dirname(later)), 0o700)
})

await check("an explicit mode still wins, and a file outside the state root keeps the umask's mode", async () => {
  const shared = path.join(stateRoot(), "shared.json")
  writeFileAtomic(shared, "{}\n", { mode: 0o640 })
  assert.equal(mode(shared), 0o640)
  const source = path.join(tmp, "project", "src", "Button.tsx")
  writeFileAtomic(source, "export {}\n")
  assert.equal(mode(source), 0o644, "a project's source file is not ours to narrow")
  assert.equal(mode(path.dirname(source)), 0o755)
  await writeFileAtomicAsync(source, "export const x = 1\n")
  assert.equal(mode(source), 0o644)
})

await check("a project spelled in another case names one folder alike in start-choice, state-dir and config (review M1; a case-split key is a known limit)", async () => {
  const { realRoot } = await import("../runtime/state-dir.mjs")
  const { projectId } = await import("../config.mjs")
  const { resolveProject, realFolder } = await import("../runtime/start-choice.mjs")
  const crypto = await import("node:crypto")
  const root = path.join(tmp, "MyApp")
  fs.mkdirSync(root)
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "my-app", dependencies: { react: "19.0.0" } }))
  const hash = (folder) => `project-${crypto.createHash("sha256").update(folder).digest("hex").slice(0, 16)}`
  const spellings = [root, `${root}/`]
  const other = path.join(tmp, "myapp")
  if (fs.existsSync(other)) spellings.push(other, `${other}/`, path.join(tmp, "MYAPP"))
  else console.log("       (case-sensitive volume: only the exact spelling to compare)")
  for (const spelling of spellings) {
    const chosen = resolveProject(spelling).projectRoot
    assert.equal(realFolder(spelling), chosen, spelling)
    assert.equal(realRoot(spelling), chosen, `realRoot(${spelling}) must match the start screen's folder`)
    assert.equal(projectId(spelling), hash(chosen), `projectId(${spelling}) must hash the start screen's folder`)
  }
})

process.umask(previousUmask)
fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
