/**
 * Zero-dependency property-based testing, counterexample shrinking,
 * model-based state-machine checking, and bounded exhaustive BFS FSM
 * model checking for Dezzi.
 *
 * Seed control: set `DEZZI_PROP_SEED=<int|hex|string>` to replay or vary runs.
 */

const ARB_TAG = Symbol.for("dezzi.prop.arbitrary")
const CMD_SEQ_TAG = Symbol.for("dezzi.prop.commandSequence")

export const DEFAULT_SEED = 0xde221001

const MAX_UINT32 = 4294967296

function hashString(text) {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

function coerceSeed(raw) {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return DEFAULT_SEED
    return raw >>> 0
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (!trimmed) return DEFAULT_SEED
    if (/^0x[0-9a-f]+$/i.test(trimmed)) return Number.parseInt(trimmed, 16) >>> 0
    if (/^-?\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10) >>> 0
    return hashString(trimmed)
  }
  return DEFAULT_SEED
}

export function resolveSeed(explicitSeed) {
  if (explicitSeed !== undefined && explicitSeed !== null) return coerceSeed(explicitSeed)
  const envSeed = typeof process !== "undefined" ? process.env?.DEZZI_PROP_SEED : undefined
  if (envSeed !== undefined && envSeed.trim() !== "") return coerceSeed(envSeed)
  return DEFAULT_SEED
}

function formatSeed(seed) {
  return `DEZZI_PROP_SEED=${seed}, hex 0x${(seed >>> 0).toString(16)}`
}

export function mulberry32(seed = DEFAULT_SEED) {
  let state = coerceSeed(seed)
  return function next() {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / MAX_UINT32
  }
}

export function createRng(seed) {
  const resolved = resolveSeed(seed)
  const nextRaw = mulberry32(resolved)

  const uint32 = () => Math.floor(nextRaw() * MAX_UINT32) >>> 0

  const next = () => nextRaw()

  const bool = (prob = 0.5) => nextRaw() < prob

  const int = (min, max) => {
    if (!Number.isInteger(min) || !Number.isInteger(max)) {
      throw new RangeError(`rng.int requires finite integer bounds, got [${min}, ${max}]`)
    }
    if (min > max) throw new RangeError(`rng.int requires min <= max, got [${min}, ${max}]`)
    if (min === max) return min === 0 ? 0 : min
    const span = max - min + 1
    let value
    if (span <= MAX_UINT32) {
      value = min + Math.floor(nextRaw() * span)
    } else {
      // Combine two 32-bit draws for 53-bit precision across large safe-integer ranges.
      const hi = uint32() >>> 5
      const lo = uint32() >>> 6
      const unit = (hi * 67108864 + lo) / 9007199254740992
      value = min + Math.floor(unit * span)
    }
    if (value > max) value = max
    return value === 0 ? 0 : value
  }

  const float = (min = 0, max = 1) => {
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      throw new RangeError(`rng.float requires finite bounds, got [${min}, ${max}]`)
    }
    if (min > max) throw new RangeError(`rng.float requires min <= max, got [${min}, ${max}]`)
    if (min === max) return min === 0 ? 0 : min
    const value = min + nextRaw() * (max - min)
    return value === 0 ? 0 : value
  }

  const pick = (items) => {
    if (!Array.isArray(items) || items.length === 0) {
      throw new RangeError("rng.pick requires a non-empty array")
    }
    return items[int(0, items.length - 1)]
  }

  const shuffle = (items) => {
    const out = Array.from(items)
    for (let i = out.length - 1; i > 0; i--) {
      const j = int(0, i)
      const tmp = out[i]
      out[i] = out[j]
      out[j] = tmp
    }
    return out
  }

  const fork = (salt = 0) => {
    const mix = typeof salt === "string" ? hashString(salt) : (salt | 0)
    const childSeed = (uint32() ^ Math.imul(mix + 0x9e3779b9, 0x85ebca6b)) >>> 0
    return createRng(childSeed)
  }

  return { seed: resolved, next, uint32, bool, int, float, pick, shuffle, fork }
}

// --- Canonical encoding & formatting ---

function isPlainObject(value) {
  if (value === null || typeof value !== "object") return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isThenable(value) {
  return value !== null && (typeof value === "object" || typeof value === "function") && typeof value.then === "function"
}

export function canonicalStringify(value) {
  const stack = new Set()

  function encode(v) {
    if (v === null) return "null"
    if (v === undefined) return "undefined"
    const kind = typeof v
    if (kind === "boolean") return v ? "true" : "false"
    if (kind === "number") {
      if (Number.isNaN(v)) return "NaN"
      if (v === Infinity) return "Infinity"
      if (v === -Infinity) return "-Infinity"
      if (Object.is(v, -0)) return "-0"
      return String(v)
    }
    if (kind === "bigint") return `${v}n`
    if (kind === "string") return JSON.stringify(v)
    if (kind === "symbol") return `Symbol(${String(v.description ?? "")})`
    if (kind === "function") return `[Function:${v.name || "anonymous"}]`
    if (stack.has(v)) return "[Circular]"
    stack.add(v)
    try {
      if (Array.isArray(v)) {
        return `[${v.map(encode).join(",")}]`
      }
      if (v instanceof Date) {
        return `Date(${Number.isNaN(v.getTime()) ? "Invalid" : v.toISOString()})`
      }
      if (v instanceof RegExp) {
        return `RegExp(${v.toString()})`
      }
      if (v instanceof Set) {
        const items = Array.from(v, encode).sort()
        return `Set[${items.join(",")}]`
      }
      if (v instanceof Map) {
        const pairs = Array.from(v.entries(), ([k, val]) => `${encode(k)}=>${encode(val)}`).sort()
        return `Map{${pairs.join(",")}}`
      }
      const keys = Object.keys(v).sort()
      const tag = isPlainObject(v) ? "" : `${v.constructor?.name ?? "Object"}`
      const body = keys.map((k) => `${JSON.stringify(k)}:${encode(v[k])}`).join(",")
      return `${tag}{${body}}`
    } finally {
      stack.delete(v)
    }
  }

  return encode(value)
}

// Returns a dedup key only for pure data values so live DOM nodes or closures are never conflated.
function safeDataKey(value, stack = new Set()) {
  if (value === null) return "null"
  if (value === undefined) return "undefined"
  const kind = typeof value
  if (kind === "boolean") return value ? "true" : "false"
  if (kind === "number") {
    if (Number.isNaN(value)) return "NaN"
    if (Object.is(value, -0)) return "-0"
    return String(value)
  }
  if (kind === "bigint") return `${value}n`
  if (kind === "string") return JSON.stringify(value)
  if (kind !== "object") return null
  if (stack.has(value)) return null
  stack.add(value)
  try {
    if (Array.isArray(value)) {
      const parts = []
      for (const item of value) {
        const k = safeDataKey(item, stack)
        if (k === null) return null
        parts.push(k)
      }
      return `[${parts.join(",")}]`
    }
    if (value instanceof Date) return `Date(${value.getTime()})`
    if (value instanceof RegExp) return `RegExp(${value.toString()})`
    if (value instanceof Set) {
      const parts = []
      for (const item of value) {
        const k = safeDataKey(item, stack)
        if (k === null) return null
        parts.push(k)
      }
      parts.sort()
      return `Set[${parts.join(",")}]`
    }
    if (value instanceof Map) {
      const parts = []
      for (const [mk, mv] of value.entries()) {
        const ek = safeDataKey(mk, stack)
        const ev = safeDataKey(mv, stack)
        if (ek === null || ev === null) return null
        parts.push(`${ek}=>${ev}`)
      }
      parts.sort()
      return `Map{${parts.join(",")}}`
    }
    if (!isPlainObject(value)) return null
    const keys = Object.keys(value).sort()
    const parts = []
    for (const k of keys) {
      const ek = safeDataKey(value[k], stack)
      if (ek === null) return null
      parts.push(`${JSON.stringify(k)}:${ek}`)
    }
    return `{${parts.join(",")}}`
  } finally {
    stack.delete(value)
  }
}

function safeClone(value, seen = new Map()) {
  if (value === null || typeof value !== "object") return value
  if (seen.has(value)) return seen.get(value)
  if (Array.isArray(value)) {
    const out = []
    seen.set(value, out)
    for (const item of value) out.push(safeClone(item, seen))
    return out
  }
  if (value instanceof Date) return new Date(value.getTime())
  if (value instanceof RegExp) return new RegExp(value.source, value.flags)
  if (value instanceof Set) {
    const out = new Set()
    seen.set(value, out)
    for (const item of value) out.add(safeClone(item, seen))
    return out
  }
  if (value instanceof Map) {
    const out = new Map()
    seen.set(value, out)
    for (const [k, v] of value.entries()) out.set(safeClone(k, seen), safeClone(v, seen))
    return out
  }
  if (!isPlainObject(value)) return value
  const out = Object.getPrototypeOf(value) === null ? Object.create(null) : {}
  seen.set(value, out)
  for (const key of Object.keys(value)) {
    out[key] = safeClone(value[key], seen)
  }
  return out
}

export function formatValue(value, maxLength = 320) {
  let text
  try {
    text = canonicalStringify(value)
  } catch {
    text = String(value)
  }
  if (text.length <= maxLength) return text
  return `${text.slice(0, maxLength - 3)}...`
}

// --- Rose trees & standalone shrinking ---

function* emptyIter() {}

export function treeOf(value, shrinkFn = emptyIter) {
  return { value, shrink: shrinkFn }
}

export function treeMap(tree, fn) {
  return {
    value: fn(tree.value),
    *shrink() {
      for (const child of tree.shrink()) {
        yield treeMap(child, fn)
      }
    },
  }
}

export function treeFilter(tree, predicate, maxVisit = 128) {
  return {
    value: tree.value,
    *shrink() {
      const queue = []
      for (const child of tree.shrink()) queue.push(child)
      let head = 0
      let visited = 0
      const seen = new Set()
      const rootKey = safeDataKey(tree.value)
      if (rootKey !== null) seen.add(rootKey)
      while (head < queue.length && visited < maxVisit) {
        const node = queue[head++]
        const key = safeDataKey(node.value)
        if (key !== null) {
          if (seen.has(key)) continue
          seen.add(key)
        }
        visited += 1
        if (predicate(node.value)) {
          yield treeFilter(node, predicate, maxVisit)
        } else {
          // Promote descendants of rejected nodes so sparse filters still shrink cleanly.
          for (const grand of node.shrink()) {
            if (queue.length < maxVisit * 4) queue.push(grand)
          }
        }
      }
    },
  }
}

function treeBind(tree, fn) {
  const inner = fn(tree.value)
  return {
    value: inner.value,
    *shrink() {
      for (const outerChild of tree.shrink()) {
        yield treeBind(outerChild, fn)
      }
      for (const innerChild of inner.shrink()) {
        yield innerChild
      }
    },
  }
}

function clamp(n, min, max) {
  if (n < min) return min
  if (n > max) return max
  return n === 0 ? 0 : n
}

export function* shrinkInt(n, min = -Infinity, max = Infinity) {
  if (!Number.isFinite(n)) return
  const target = clamp(0, min, max)
  if (n === target) return
  const seen = new Set([n])
  const emit = (v) => {
    const clean = v === 0 ? 0 : v
    if (clean < min || clean > max || seen.has(clean)) return null
    seen.add(clean)
    return clean
  }

  const first = emit(target)
  if (first !== null) yield first

  if (n < 0) {
    const mirror = emit(-n)
    if (mirror !== null) yield mirror
  }

  let step = Math.trunc((n - target) / 2)
  while (step !== 0) {
    const next = emit(n - step)
    if (next !== null) yield next
    step = Math.trunc(step / 2)
  }

  const neighbor = emit(n > target ? n - 1 : n + 1)
  if (neighbor !== null) yield neighbor
}

export function* shrinkFloat(x, min = -Infinity, max = Infinity) {
  const target = clamp(0, min, max)
  if (Number.isNaN(x)) {
    yield target
    return
  }
  if (!Number.isFinite(x)) {
    yield target
    const unit = clamp(x > 0 ? 1 : -1, min, max)
    if (unit !== target) yield unit
    return
  }
  if (Object.is(x, target)) return

  const seen = new Set([x])
  const dist = Math.abs(x - target)
  const emit = (v) => {
    const clean = v === 0 ? 0 : v
    if (!Number.isFinite(clean) || clean < min || clean > max || seen.has(clean)) return null
    seen.add(clean)
    return clean
  }

  const first = emit(target)
  if (first !== null) yield first

  if (x < 0) {
    const mirror = emit(-x)
    if (mirror !== null) yield mirror
  }

  for (const simple of [Math.trunc(x), Math.round(x), Number(x.toFixed(1)), Number(x.toFixed(2))]) {
    if (Math.abs(simple - target) <= dist) {
      const next = emit(simple)
      if (next !== null) yield next
    }
  }

  let cur = (x + target) / 2
  for (let i = 0; i < 8; i++) {
    if (Math.abs(x - cur) <= 1e-9) break
    const next = emit(cur)
    if (next !== null) yield next
    cur = (x + cur) / 2
  }
}

function* shrinkSliceIndices(length, minLength = 0) {
  if (length <= minLength) return
  const seen = new Set()
  const emit = (start, end) => {
    const key = `${start}:${end}`
    if (seen.has(key)) return null
    seen.add(key)
    return [start, end]
  }

  // Try jumping straight to the minimum length prefix (and suffix when non-empty).
  const toMin = emit(minLength, length)
  if (toMin) yield toMin
  if (minLength > 0 && length > minLength) {
    const suffix = emit(0, length - minLength)
    if (suffix) yield suffix
  }

  // Delta-debugging chunk bisection from largest removable chunk down to single elements.
  let chunk = Math.floor((length - minLength) / 2)
  while (chunk >= 1) {
    for (let offset = 0; offset < length; offset += chunk) {
      const end = Math.min(length, offset + chunk)
      if (length - (end - offset) < minLength) continue
      const pair = emit(offset, end)
      if (pair) yield pair
    }
    chunk = Math.floor(chunk / 2)
  }
}

export function* shrinkString(str, options = {}) {
  if (typeof str !== "string") return
  const minLength = typeof options === "number" ? options : (options.minLength ?? 0)
  const chars = Array.from(str)
  const alphabet = typeof options === "object" && options.alphabet ? Array.from(options.alphabet) : null

  if (str.length > minLength) {
    const minChars = chars.length === str.length ? minLength : Math.ceil(minLength / 2)
    for (const [start, end] of shrinkSliceIndices(chars.length, minChars)) {
      const next = chars.slice(0, start).concat(chars.slice(end)).join("")
      if (next.length >= minLength && next.length < str.length) yield next
    }
  }

  // Simplify individual characters toward simpler replacements within the allowed alphabet.
  const targets = alphabet
    ? Array.from(new Set([alphabet[0], "a", "0", " "].filter((c) => alphabet.includes(c))))
    : ["a", "0", " "]

  for (let i = 0; i < chars.length; i++) {
    const cur = chars[i]
    for (const replacement of targets) {
      if (replacement === cur) continue
      if (alphabet) {
        const curIdx = alphabet.indexOf(cur)
        const repIdx = alphabet.indexOf(replacement)
        if (curIdx >= 0 && repIdx >= curIdx) continue
      } else if (cur.codePointAt(0) <= replacement.codePointAt(0)) {
        continue
      }
      const next = chars.slice(0, i).concat([replacement], chars.slice(i + 1)).join("")
      if (next.length >= minLength) yield next
    }
  }
}

export function* shrinkArray(arr, shrinkItem = shrink, minLength = 0) {
  if (!Array.isArray(arr)) return
  for (const [start, end] of shrinkSliceIndices(arr.length, minLength)) {
    yield arr.slice(0, start).concat(arr.slice(end))
  }
  for (let i = 0; i < arr.length; i++) {
    for (const smaller of shrinkItem(arr[i])) {
      yield arr.slice(0, i).concat([smaller], arr.slice(i + 1))
    }
  }
}

export function* shrinkObject(obj, shrinkField = shrink, { allowDeleteKeys = false } = {}) {
  if (!isPlainObject(obj)) return
  const keys = Object.keys(obj)
  if (allowDeleteKeys && keys.length > 0) {
    for (const [start, end] of shrinkSliceIndices(keys.length, 0)) {
      const kept = keys.slice(0, start).concat(keys.slice(end))
      const next = Object.getPrototypeOf(obj) === null ? Object.create(null) : {}
      for (const k of kept) next[k] = obj[k]
      yield next
    }
  }
  for (const key of keys) {
    for (const smaller of shrinkField(obj[key], key)) {
      const next = Object.getPrototypeOf(obj) === null ? Object.create(null) : {}
      for (const k of keys) next[k] = k === key ? smaller : obj[k]
      yield next
    }
  }
}

export function* shrinkCommands(seq, shrinkCmd = shrink, minLength = 0) {
  if (!Array.isArray(seq)) return
  const emittedSlices = new Set()
  const emitRange = (start, end) => {
    const key = `${start}:${end}`
    if (emittedSlices.has(key)) return null
    emittedSlices.add(key)
    return seq.slice(0, start).concat(seq.slice(end))
  }

  // Try minimum prefix, dropping the tail first, then ddmin chunk bisection.
  if (seq.length > minLength) {
    const minimal = emitRange(minLength, seq.length)
    if (minimal) yield minimal
    if (seq.length - 1 > minLength) {
      const dropLast = emitRange(seq.length - 1, seq.length)
      if (dropLast) yield dropLast
    }
    for (const [start, end] of shrinkSliceIndices(seq.length, minLength)) {
      const next = emitRange(start, end)
      if (next) yield next
    }
  }

  for (let i = 0; i < seq.length; i++) {
    for (const smaller of shrinkCmd(seq[i])) {
      yield seq.slice(0, i).concat([smaller], seq.slice(i + 1))
    }
  }
}

export function* shrink(value) {
  if (typeof value === "boolean") {
    if (value) yield false
    return
  }
  if (typeof value === "number") {
    if (Number.isInteger(value)) yield* shrinkInt(value)
    else yield* shrinkFloat(value)
    return
  }
  if (typeof value === "bigint") {
    if (value === 0n) return
    const seen = new Set([value])
    yield 0n
    seen.add(0n)
    if (value < 0n && !seen.has(-value)) {
      seen.add(-value)
      yield -value
    }
    let step = value / 2n
    while (step !== 0n) {
      const next = value - step
      if (!seen.has(next)) {
        seen.add(next)
        yield next
      }
      step = step / 2n
    }
    const neighbor = value > 0n ? value - 1n : value + 1n
    if (!seen.has(neighbor)) yield neighbor
    return
  }
  if (typeof value === "string") {
    yield* shrinkString(value)
    return
  }
  if (Array.isArray(value)) {
    yield* shrinkArray(value, shrink)
    return
  }
  if (value instanceof Set) {
    for (const smaller of shrinkArray(Array.from(value), shrink)) {
      yield new Set(smaller)
    }
    return
  }
  if (value instanceof Map) {
    for (const smaller of shrinkArray(Array.from(value.entries()), shrink)) {
      yield new Map(smaller)
    }
    return
  }
  if (isPlainObject(value)) {
    yield* shrinkObject(value, shrink)
  }
}

function valueToTree(value, shrinkFn = shrink) {
  return {
    value,
    *shrink() {
      for (const next of shrinkFn(value)) {
        yield valueToTree(next, shrinkFn)
      }
    },
  }
}

function intTree(value, min, max) {
  return {
    value,
    *shrink() {
      for (const next of shrinkInt(value, min, max)) {
        yield intTree(next, min, max)
      }
    },
  }
}

function floatTree(value, min, max) {
  return {
    value,
    *shrink() {
      for (const next of shrinkFloat(value, min, max)) {
        yield floatTree(next, min, max)
      }
    },
  }
}

function stringTree(value, minLength, alphabet) {
  const opts = alphabet ? { minLength, alphabet } : { minLength }
  return {
    value,
    *shrink() {
      for (const next of shrinkString(value, opts)) {
        yield stringTree(next, minLength, alphabet)
      }
    },
  }
}

function arrayTree(trees, minLength = 0) {
  return {
    value: trees.map((t) => t.value),
    *shrink() {
      for (const [start, end] of shrinkSliceIndices(trees.length, minLength)) {
        yield arrayTree(trees.slice(0, start).concat(trees.slice(end)), minLength)
      }
      for (let i = 0; i < trees.length; i++) {
        for (const child of trees[i].shrink()) {
          yield arrayTree(trees.slice(0, i).concat([child], trees.slice(i + 1)), minLength)
        }
      }
    },
  }
}

function commandSeqTree(trees, minLength = 0) {
  return {
    value: trees.map((t) => t.value),
    truncate(length) {
      return commandSeqTree(trees.slice(0, length), Math.min(minLength, length))
    },
    *shrink() {
      const emitted = new Set()
      const emitSlice = (start, end) => {
        const key = `${start}:${end}`
        if (emitted.has(key)) return null
        emitted.add(key)
        return commandSeqTree(trees.slice(0, start).concat(trees.slice(end)), minLength)
      }

      if (trees.length > minLength) {
        const toMin = emitSlice(minLength, trees.length)
        if (toMin) yield toMin
        if (trees.length - 1 > minLength) {
          const dropLast = emitSlice(trees.length - 1, trees.length)
          if (dropLast) yield dropLast
        }
        for (const [start, end] of shrinkSliceIndices(trees.length, minLength)) {
          const next = emitSlice(start, end)
          if (next) yield next
        }
      }

      for (let i = 0; i < trees.length; i++) {
        for (const child of trees[i].shrink()) {
          yield commandSeqTree(trees.slice(0, i).concat([child], trees.slice(i + 1)), minLength)
        }
      }
    },
  }
}

function recordTree(keys, trees) {
  const value = {}
  for (let i = 0; i < keys.length; i++) value[keys[i]] = trees[i].value
  return {
    value,
    *shrink() {
      for (let i = 0; i < keys.length; i++) {
        for (const child of trees[i].shrink()) {
          yield recordTree(keys, trees.slice(0, i).concat([child], trees.slice(i + 1)))
        }
      }
    },
  }
}

function dictTree(entries, minLength = 0) {
  const value = {}
  for (const [k, t] of entries) value[k] = t.value
  return {
    value,
    *shrink() {
      for (const [start, end] of shrinkSliceIndices(entries.length, minLength)) {
        yield dictTree(entries.slice(0, start).concat(entries.slice(end)), minLength)
      }
      for (let i = 0; i < entries.length; i++) {
        const [k, t] = entries[i]
        for (const child of t.shrink()) {
          yield dictTree(entries.slice(0, i).concat([[k, child]], entries.slice(i + 1)), minLength)
        }
      }
    },
  }
}

function tupleTree(trees) {
  return {
    value: trees.map((t) => t.value),
    *shrink() {
      for (let i = 0; i < trees.length; i++) {
        for (const child of trees[i].shrink()) {
          yield tupleTree(trees.slice(0, i).concat([child], trees.slice(i + 1)))
        }
      }
    },
  }
}

// --- Arbitrary construction & combinators ---

export function isArbitrary(value) {
  return Boolean(value && typeof value === "object" && (value[ARB_TAG] || typeof value.generate === "function"))
}

export function createArbitrary({ generateTree, generate, shrink: shrinkFn, tag }) {
  const buildTree = generateTree ?? ((rng, size) => valueToTree(generate(rng, size), shrinkFn ?? shrink))
  const arbObj = {
    [ARB_TAG]: true,
    generateTree: buildTree,
    generate(rng, size = 100) {
      return buildTree(rng, size).value
    },
    shrink(value) {
      return (shrinkFn ?? shrink)(value)
    },
    map(fn) {
      return gen.map(arbObj, fn)
    },
    filter(predicate, opts) {
      return gen.filter(arbObj, predicate, opts)
    },
    flatMap(fn) {
      return gen.flatMap(arbObj, fn)
    },
    chain(fn) {
      return gen.flatMap(arbObj, fn)
    },
    nullable(prob) {
      return gen.nullable(arbObj, prob)
    },
    optional(prob) {
      return gen.optional(arbObj, prob)
    },
  }
  if (tag) arbObj[tag] = true
  return arbObj
}

function generateTreeFor(arbitrary, rng, size = 100) {
  if (typeof arbitrary.generateTree === "function") return arbitrary.generateTree(rng, size)
  const value = arbitrary.generate(rng, size)
  const shrinkFn = typeof arbitrary.shrink === "function" ? (v) => arbitrary.shrink(v) : shrink
  return valueToTree(value, shrinkFn)
}

function parseLengthBounds(minOrOpts, maxArg, defaultMin = 0, defaultMax = 10) {
  let min = defaultMin
  let max = defaultMax
  if (typeof minOrOpts === "number") {
    min = minOrOpts
    max = maxArg !== undefined ? maxArg : Math.max(min, defaultMax)
  } else if (minOrOpts && typeof minOrOpts === "object") {
    min = minOrOpts.minLength ?? minOrOpts.min ?? defaultMin
    max = minOrOpts.maxLength ?? minOrOpts.max ?? Math.max(min, defaultMax)
  }
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || min > max) {
    throw new RangeError(`invalid length bounds: min=${min}, max=${max}`)
  }
  return { min, max }
}

const ASCII_PRINTABLE = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join("")
const CHARSETS = {
  ascii: ASCII_PRINTABLE,
  alpha: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
  alnum: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
  digits: "0123456789",
  hex: "0123456789abcdef",
  ident: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-",
}
const UTF8_EDGE_CHARS = ["é", "ü", "ñ", "Ω", "中", "文", "😀", "🚀", "—", "…", "\"", "'", "\\", "\t", "\n"]

function normalizeChoices(args) {
  const choices = args.length === 1 && Array.isArray(args[0]) ? args[0] : args
  if (choices.length === 0) throw new RangeError("gen.oneOf requires at least one choice")
  return choices
}

function toCommandArb(entry) {
  if (isArbitrary(entry)) return entry
  if (isPlainObject(entry) && ("type" in entry || "name" in entry)) {
    const type = entry.type ?? entry.name
    const payloadArb = entry.arb ?? entry.args ?? entry.gen ?? entry.payload
    if (!payloadArb) return gen.constant({ type })
    if (!isArbitrary(payloadArb)) {
      throw new TypeError(`command "${type}" payload must be an arbitrary`)
    }
    return gen.map(payloadArb, (payload) =>
      isPlainObject(payload) ? { type, ...payload } : { type, payload },
    )
  }
  return gen.constant(entry)
}

function normalizeCommandItemArb(spec) {
  if (isArbitrary(spec)) return spec
  if (Array.isArray(spec)) {
    if (spec.length === 0) throw new RangeError("gen.commands requires at least one command")
    const hasWeights = spec.some((entry) => isPlainObject(entry) && typeof entry.weight === "number")
    if (hasWeights) {
      return gen.frequency(spec.map((entry) => [isPlainObject(entry) && typeof entry.weight === "number" ? entry.weight : 1, toCommandArb(entry)]))
    }
    return gen.oneOf(spec.map(toCommandArb))
  }
  if (isPlainObject(spec)) {
    const keys = Object.keys(spec)
    if (keys.length === 0) throw new RangeError("gen.commands object spec requires at least one key")
    const list = keys.map((type) => {
      const value = spec[type]
      if (value === null || value === undefined) return gen.constant({ type })
      if (!isArbitrary(value)) {
        throw new TypeError(`gen.commands["${type}"] must be an arbitrary or null`)
      }
      return gen.map(value, (payload) =>
        isPlainObject(payload) ? { type, ...payload } : { type, value: payload },
      )
    })
    return gen.oneOf(list)
  }
  throw new TypeError("gen.commands expects an arbitrary, array of commands, or record of arbitraries")
}

export const gen = {
  bool(prob = 0.5) {
    return createArbitrary({
      generateTree(rng) {
        const value = rng.bool(prob)
        return treeOf(value, function* () {
          if (value) yield treeOf(false)
        })
      },
      *shrink(value) {
        if (value) yield false
      },
    })
  },

  int(minOrOpts = -100, maxArg = 100) {
    const min = typeof minOrOpts === "object" && minOrOpts !== null ? (minOrOpts.min ?? -100) : minOrOpts
    const max = typeof minOrOpts === "object" && minOrOpts !== null ? (minOrOpts.max ?? 100) : maxArg
    if (!Number.isInteger(min) || !Number.isInteger(max) || min > max) {
      throw new RangeError(`gen.int requires integer bounds min <= max, got [${min}, ${max}]`)
    }
    const edges = Array.from(new Set([min, max, 0, 1, -1].filter((n) => n >= min && n <= max)))
    return createArbitrary({
      generateTree(rng) {
        const value = max - min > 4 && rng.bool(0.1) ? rng.pick(edges) : rng.int(min, max)
        return intTree(value, min, max)
      },
      shrink: (value) => shrinkInt(value, min, max),
    })
  },

  float(minOrOpts = 0, maxArg = 1, opts = {}) {
    const min = typeof minOrOpts === "object" && minOrOpts !== null ? (minOrOpts.min ?? 0) : minOrOpts
    const max = typeof minOrOpts === "object" && minOrOpts !== null ? (minOrOpts.max ?? 1) : maxArg
    const allowSpecial = typeof minOrOpts === "object" && minOrOpts !== null ? Boolean(minOrOpts.allowSpecial) : Boolean(opts.allowSpecial)
    if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
      throw new RangeError(`gen.float requires finite bounds min <= max, got [${min}, ${max}]`)
    }
    const edges = Array.from(new Set([min, max, 0].filter((n) => n >= min && n <= max)))
    return createArbitrary({
      generateTree(rng) {
        let value
        if (allowSpecial && rng.bool(0.05)) {
          value = rng.pick([NaN, Infinity, -Infinity, -0])
        } else if (min < max && rng.bool(0.1)) {
          value = rng.pick(edges)
        } else {
          value = rng.float(min, max)
        }
        return floatTree(value, min, max)
      },
      shrink: (value) => shrinkFloat(value, min, max),
    })
  },

  constant(value) {
    return createArbitrary({
      generateTree() {
        return treeOf(value)
      },
      shrink: emptyIter,
    })
  },

  oneOf(...args) {
    const choices = normalizeChoices(args)
    return createArbitrary({
      generateTree(rng, size) {
        const index = rng.int(0, choices.length - 1)
        const chosen = choices[index]
        const fallbackRng = rng.fork(0)
        const baseTree = isArbitrary(chosen) ? generateTreeFor(chosen, rng, size) : treeOf(chosen)
        if (index === 0) return baseTree
        return {
          value: baseTree.value,
          *shrink() {
            // Try simpler earlier choices first before shrinking inside the chosen branch.
            const first = choices[0]
            yield isArbitrary(first) ? generateTreeFor(first, fallbackRng.fork(1), size) : treeOf(first)
            if (!isArbitrary(chosen)) {
              for (let i = 1; i < index; i++) {
                if (!isArbitrary(choices[i])) yield treeOf(choices[i])
              }
            }
            yield* baseTree.shrink()
          },
        }
      },
    })
  },

  frequency(...args) {
    const raw = args.length === 1 && Array.isArray(args[0]) && !(args[0].length === 2 && typeof args[0][0] === "number")
      ? args[0]
      : args
    if (raw.length === 0) throw new RangeError("gen.frequency requires at least one weighted entry")
    const entries = raw.map((item) => {
      let weight
      let choice
      if (Array.isArray(item)) {
        weight = item[0]
        choice = item[1]
      } else if (isPlainObject(item)) {
        weight = item.weight
        choice = item.arbitrary ?? item.arb ?? item.gen ?? item.value
      } else {
        throw new TypeError("gen.frequency entries must be [weight, arb] or { weight, arbitrary }")
      }
      if (typeof weight !== "number" || !Number.isFinite(weight) || weight < 0) {
        throw new RangeError(`gen.frequency weight must be a non-negative finite number, got ${weight}`)
      }
      return { weight, choice }
    })
    const total = entries.reduce((sum, e) => sum + e.weight, 0)
    if (!(total > 0)) throw new RangeError("gen.frequency requires positive total weight")
    const firstPositive = entries.findIndex((e) => e.weight > 0)

    return createArbitrary({
      generateTree(rng, size) {
        let roll = rng.float(0, total)
        let index = firstPositive
        for (let i = 0; i < entries.length; i++) {
          if (entries[i].weight === 0) continue
          roll -= entries[i].weight
          if (roll < 0) {
            index = i
            break
          }
        }
        const chosen = entries[index].choice
        const fallbackRng = rng.fork(0)
        const baseTree = isArbitrary(chosen) ? generateTreeFor(chosen, rng, size) : treeOf(chosen)
        if (index === firstPositive) return baseTree
        return {
          value: baseTree.value,
          *shrink() {
            const first = entries[firstPositive].choice
            yield isArbitrary(first) ? generateTreeFor(first, fallbackRng.fork(1), size) : treeOf(first)
            yield* baseTree.shrink()
          },
        }
      },
    })
  },

  array(itemArb, minOrOpts, maxArg) {
    if (!isArbitrary(itemArb)) throw new TypeError("gen.array requires an arbitrary item generator")
    const { min, max } = parseLengthBounds(minOrOpts, maxArg, 0, 10)
    return createArbitrary({
      generateTree(rng, size) {
        const cap = Math.max(min, Math.min(max, min + Math.ceil(((max - min) * size) / 100)))
        const len = rng.int(min, cap)
        const trees = []
        for (let i = 0; i < len; i++) {
          trees.push(generateTreeFor(itemArb, rng, size))
        }
        return arrayTree(trees, min)
      },
      shrink: (value) => shrinkArray(value, (item) => itemArb.shrink(item), min),
    })
  },

  string(minOrOpts, maxArg) {
    const opts = typeof minOrOpts === "object" && minOrOpts !== null ? minOrOpts : {}
    const { min, max } = parseLengthBounds(minOrOpts, maxArg, 0, 24)
    const explicitAlphabet = opts.alphabet
      ? Array.from(opts.alphabet)
      : opts.charset && CHARSETS[opts.charset]
        ? Array.from(CHARSETS[opts.charset])
        : null
    if (explicitAlphabet && explicitAlphabet.length === 0) {
      throw new RangeError("gen.string alphabet must be non-empty")
    }
    const asciiChars = Array.from(ASCII_PRINTABLE)
    const allowUnicode = !explicitAlphabet && opts.charset !== "ascii"

    return createArbitrary({
      generateTree(rng, size) {
        const cap = Math.max(min, Math.min(max, min + Math.ceil(((max - min) * size) / 100)))
        const targetCount = rng.int(min, cap)
        const chars = []
        let utf16Len = 0
        while (chars.length < targetCount || utf16Len < min) {
          let ch
          if (explicitAlphabet) {
            ch = rng.pick(explicitAlphabet)
          } else if (allowUnicode && rng.bool(0.12)) {
            ch = rng.pick(UTF8_EDGE_CHARS)
          } else {
            ch = rng.pick(asciiChars)
          }
          if (utf16Len + ch.length > max) {
            if (explicitAlphabet) break
            ch = rng.pick(asciiChars)
            if (utf16Len + ch.length > max) break
          }
          chars.push(ch)
          utf16Len += ch.length
        }
        return stringTree(chars.join(""), min, explicitAlphabet)
      },
      shrink: (value) => shrinkString(value, { minLength: min, alphabet: explicitAlphabet ?? undefined }),
    })
  },

  ascii(minOrOpts, maxArg) {
    const { min, max } = parseLengthBounds(minOrOpts, maxArg, 0, 24)
    return gen.string({ minLength: min, maxLength: max, charset: "ascii" })
  },

  record(shape) {
    if (!isPlainObject(shape)) throw new TypeError("gen.record expects a plain object shape")
    const keys = Object.keys(shape)
    for (const key of keys) {
      if (!isArbitrary(shape[key])) {
        throw new TypeError(`gen.record field "${key}" must be an arbitrary (wrap literals with gen.constant)`)
      }
    }
    return createArbitrary({
      generateTree(rng, size) {
        const trees = keys.map((key) => generateTreeFor(shape[key], rng, size))
        return recordTree(keys, trees)
      },
      shrink(value) {
        return shrinkObject(value, (fieldVal, key) => (shape[key] ? shape[key].shrink(fieldVal) : shrink(fieldVal)))
      },
    })
  },

  dict(keyArb, valueArb, minOrOpts, maxArg) {
    if (!isArbitrary(keyArb) || !isArbitrary(valueArb)) {
      throw new TypeError("gen.dict requires key and value arbitraries")
    }
    const { min, max } = parseLengthBounds(minOrOpts, maxArg, 0, 8)
    return createArbitrary({
      generateTree(rng, size) {
        const target = rng.int(min, max)
        const entries = []
        const seen = new Set()
        let attempts = 0
        while (entries.length < target && attempts < target * 10 + 16) {
          attempts += 1
          const key = String(keyArb.generate(rng, size))
          if (key === "__proto__" || seen.has(key)) continue
          seen.add(key)
          entries.push([key, generateTreeFor(valueArb, rng, size)])
        }
        return dictTree(entries, Math.min(min, entries.length))
      },
      shrink: (value) => shrinkObject(value, (v) => valueArb.shrink(v), { allowDeleteKeys: true }),
    })
  },

  tuple(...args) {
    const arbs = args.length === 1 && Array.isArray(args[0]) ? args[0] : args
    for (let i = 0; i < arbs.length; i++) {
      if (!isArbitrary(arbs[i])) throw new TypeError(`gen.tuple element ${i} must be an arbitrary`)
    }
    return createArbitrary({
      generateTree(rng, size) {
        return tupleTree(arbs.map((a) => generateTreeFor(a, rng, size)))
      },
    })
  },

  nullable(arb, nullProb = 0.2) {
    if (!isArbitrary(arb)) throw new TypeError("gen.nullable requires an arbitrary")
    return createArbitrary({
      generateTree(rng, size) {
        if (rng.bool(nullProb)) return treeOf(null)
        const inner = generateTreeFor(arb, rng, size)
        return {
          value: inner.value,
          *shrink() {
            yield treeOf(null)
            yield* inner.shrink()
          },
        }
      },
      *shrink(value) {
        if (value === null) return
        yield null
        yield* arb.shrink(value)
      },
    })
  },

  optional(arb, undefProb = 0.2) {
    if (!isArbitrary(arb)) throw new TypeError("gen.optional requires an arbitrary")
    return createArbitrary({
      generateTree(rng, size) {
        if (rng.bool(undefProb)) return treeOf(undefined)
        const inner = generateTreeFor(arb, rng, size)
        return {
          value: inner.value,
          *shrink() {
            yield treeOf(undefined)
            yield* inner.shrink()
          },
        }
      },
      *shrink(value) {
        if (value === undefined) return
        yield undefined
        yield* arb.shrink(value)
      },
    })
  },

  subset(items, minOrOpts, maxArg) {
    if (!Array.isArray(items)) throw new TypeError("gen.subset requires an array of items")
    const { min, max } = parseLengthBounds(minOrOpts, maxArg, 0, items.length)
    const clampedMax = Math.min(max, items.length)
    if (min > items.length) {
      throw new RangeError(`gen.subset minLength (${min}) exceeds items.length (${items.length})`)
    }
    return createArbitrary({
      generateTree(rng) {
        const count = rng.int(min, clampedMax)
        const indices = Array.from({ length: items.length }, (_, i) => i)
        for (let i = 0; i < count; i++) {
          const j = rng.int(i, indices.length - 1)
          const tmp = indices[i]
          indices[i] = indices[j]
          indices[j] = tmp
        }
        const chosen = indices.slice(0, count).sort((a, b) => a - b)
        const trees = chosen.map((idx) => treeOf(items[idx]))
        return arrayTree(trees, min)
      },
      shrink: (value) => shrinkArray(value, emptyIter, min),
    })
  },

  map(arb, fn) {
    if (!isArbitrary(arb)) throw new TypeError("gen.map requires an arbitrary")
    if (typeof fn !== "function") throw new TypeError("gen.map requires a mapping function")
    return createArbitrary({
      generateTree(rng, size) {
        return treeMap(generateTreeFor(arb, rng, size), fn)
      },
    })
  },

  filter(arb, predicate, { maxAttempts = 200 } = {}) {
    if (!isArbitrary(arb)) throw new TypeError("gen.filter requires an arbitrary")
    if (typeof predicate !== "function") throw new TypeError("gen.filter requires a predicate function")
    return createArbitrary({
      generateTree(rng, size) {
        for (let i = 0; i < maxAttempts; i++) {
          const tree = generateTreeFor(arb, rng, size)
          if (predicate(tree.value)) return treeFilter(tree, predicate)
        }
        throw new Error(`gen.filter exhausted ${maxAttempts} attempts without matching predicate`)
      },
      *shrink(value) {
        for (const next of arb.shrink(value)) {
          if (predicate(next)) yield next
        }
      },
    })
  },

  flatMap(arb, fn) {
    if (!isArbitrary(arb)) throw new TypeError("gen.flatMap requires an arbitrary")
    if (typeof fn !== "function") throw new TypeError("gen.flatMap requires a function returning an arbitrary")
    return createArbitrary({
      generateTree(rng, size) {
        const innerSeed = rng.uint32()
        const outer = generateTreeFor(arb, rng, size)
        return treeBind(outer, (value) => {
          const nextArb = fn(value)
          if (!isArbitrary(nextArb)) throw new TypeError("gen.flatMap callback must return an arbitrary")
          return generateTreeFor(nextArb, createRng(innerSeed), size)
        })
      },
    })
  },

  chain(arb, fn) {
    return gen.flatMap(arb, fn)
  },

  // --- Domain-specific generators ---

  rect(opts = {}) {
    const minX = opts.minX ?? -200
    const maxX = opts.maxX ?? 1600
    const minY = opts.minY ?? -200
    const maxY = opts.maxY ?? 1200
    const minWidth = opts.minWidth ?? 0
    const maxWidth = opts.maxWidth ?? 1440
    const minHeight = opts.minHeight ?? 0
    const maxHeight = opts.maxHeight ?? 900
    const num = opts.integer === false ? (a, b) => gen.float(a, b) : (a, b) => gen.int(a, b)
    const base = gen.record({
      left: num(minX, maxX),
      top: num(minY, maxY),
      width: num(minWidth, maxWidth),
      height: num(minHeight, maxHeight),
    })
    return gen.map(base, ({ left, top, width, height }) => ({
      x: left,
      y: top,
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
    }))
  },

  cssColor(opts = {}) {
    const hexByte = gen.map(gen.int(0, 255), (n) => n.toString(16).padStart(2, "0"))
    const hexNib = gen.oneOf("0", "3", "6", "9", "c", "f")
    const alpha = gen.oneOf(0, 0.25, 0.5, 0.75, 1, gen.map(gen.int(0, 100), (n) => Number((n / 100).toFixed(2))))
    const channel = gen.int(0, 255)
    const pct = gen.int(0, 100)
    const unit = gen.map(gen.int(0, 1000), (n) => Number((n / 1000).toFixed(3)))

    const forms = [
      gen.map(gen.tuple(hexByte, hexByte, hexByte), ([r, g, b]) => `#${r}${g}${b}`),
      gen.map(gen.tuple(hexNib, hexNib, hexNib), ([r, g, b]) => `#${r}${g}${b}`),
      gen.map(gen.tuple(hexByte, hexByte, hexByte, hexByte), ([r, g, b, a]) => `#${r}${g}${b}${a}`),
      gen.map(gen.tuple(channel, channel, channel), ([r, g, b]) => `rgb(${r}, ${g}, ${b})`),
      gen.map(gen.tuple(channel, channel, channel, alpha), ([r, g, b, a]) => `rgba(${r}, ${g}, ${b}, ${a})`),
      gen.map(gen.tuple(channel, channel, channel, alpha), ([r, g, b, a]) => `rgb(${r} ${g} ${b} / ${a})`),
      gen.map(gen.tuple(gen.int(0, 360), pct, pct), ([h, s, l]) => `hsl(${h}, ${s}%, ${l}%)`),
      gen.map(gen.tuple(gen.int(0, 360), pct, pct, alpha), ([h, s, l, a]) => `hsl(${h} ${s}% ${l}% / ${a})`),
      gen.map(gen.tuple(unit, gen.map(gen.int(0, 370), (n) => Number((n / 1000).toFixed(3))), gen.int(0, 360)), ([l, c, h]) => `oklch(${l} ${c} ${h})`),
      gen.map(gen.tuple(unit, gen.map(gen.int(0, 370), (n) => Number((n / 1000).toFixed(3))), gen.int(0, 360), alpha), ([l, c, h, a]) => `oklch(${l} ${c} ${h} / ${a})`),
      gen.map(gen.tuple(unit, unit, unit), ([r, g, b]) => `color(display-p3 ${r} ${g} ${b})`),
      gen.map(gen.tuple(unit, unit, unit, alpha), ([r, g, b, a]) => `color(display-p3 ${r} ${g} ${b} / ${a})`),
      gen.oneOf("transparent", "currentColor", "black", "white", "rebeccapurple"),
    ]
    if (opts.includeVars) {
      const tokenName = gen.oneOf("accent", "surface-1", "fg-muted", "brand-500")
      forms.push(gen.map(tokenName, (name) => `var(--${name})`))
    }
    return gen.oneOf(forms)
  },

  cssValue(opts = {}) {
    const kind = opts.kind ?? "all"
    const unit = gen.oneOf("px", "rem", "em", "%", "vw", "vh", "dvh", "ch")
    const length = gen.frequency(
      [2, gen.constant("0")],
      [6, gen.map(gen.tuple(gen.int(-64, 640), unit), ([n, u]) => `${n}${u}`)],
      [2, gen.map(gen.tuple(gen.map(gen.int(-40, 120), (n) => Number((n / 4).toFixed(2))), unit), ([n, u]) => `${n}${u}`)],
    )
    if (kind === "length") return length
    const color = gen.cssColor({ includeVars: true })
    if (kind === "color") return color

    const keyword = gen.oneOf("auto", "none", "inherit", "initial", "unset", "fit-content", "min-content", "max-content")
    const calc = gen.map(
      gen.tuple(length, gen.oneOf("+", "-"), length),
      ([a, op, b]) => `calc(${a} ${op} ${b})`,
    )
    const tokenName = gen.oneOf("space-2", "radius-md", "color-bg", "vh-box", "font-sans")
    const cssVar = gen.oneOf(
      gen.map(tokenName, (name) => `var(--${name})`),
      gen.map(gen.tuple(tokenName, length), ([name, fb]) => `var(--${name}, ${fb})`),
    )
    const shorthand = gen.oneOf(
      gen.map(gen.tuple(length, length), ([a, b]) => `${a} ${b}`),
      gen.map(gen.tuple(gen.int(0, 4), gen.oneOf("solid", "dashed", "none"), color), ([w, s, c]) => `${w}px ${s} ${c}`),
      gen.map(gen.tuple(gen.int(-8, 8), gen.int(0, 16), gen.int(0, 24), color), ([x, y, b, c]) => `${x}px ${y}px ${b}px ${c}`),
    )
    const urlVal = gen.map(
      gen.oneOf("/img/hero-2vw.png", "https://example.com/a%20b.svg", "data:image/svg+xml;utf8,<svg/>"),
      (u) => `url("${u}")`,
    )

    return gen.frequency(
      [4, length],
      [3, color],
      [2, keyword],
      [2, calc],
      [2, cssVar],
      [2, shorthand],
      [1, urlVal],
    )
  },

  urlPath(opts = {}) {
    const maxSegments = opts.maxSegments ?? 5
    const allowQuery = opts.allowQuery ?? true
    const allowHash = opts.allowHash ?? true
    const segment = gen.frequency(
      [5, gen.string({ minLength: 1, maxLength: 12, charset: "ident" })],
      [2, gen.oneOf("app", "settings", "users", "42", "docs", "v2", "index.html", "a%20b")],
    )
    const segments = gen.array(segment, 0, maxSegments)
    const queryPair = gen.map(
      gen.tuple(gen.string({ minLength: 1, maxLength: 8, charset: "alpha" }), gen.string({ minLength: 0, maxLength: 10, charset: "alnum" })),
      ([k, v]) => `${k}=${v}`,
    )
    const query = allowQuery
      ? gen.frequency([3, gen.constant("")], [1, gen.map(gen.array(queryPair, 1, 3), (pairs) => `?${pairs.join("&")}`)])
      : gen.constant("")
    const hash = allowHash
      ? gen.frequency(
          [4, gen.constant("")],
          [1, gen.map(gen.string({ minLength: 1, maxLength: 10, charset: "ident" }), (h) => `#${h}`)],
          [1, gen.map(gen.string({ minLength: 1, maxLength: 10, charset: "ident" }), (h) => `#/${h}`)],
        )
      : gen.constant("")
    const trailing = gen.frequency([4, gen.constant("")], [1, gen.constant("/")])

    return gen.map(gen.tuple(segments, trailing, query, hash), ([segs, slash, q, h]) => {
      const base = segs.length === 0 ? "/" : `/${segs.join("/")}${slash}`
      return `${base}${q}${h}`
    })
  },

  url(opts = {}) {
    const pathArb = gen.urlPath({ allowQuery: opts.allowQuery ?? true, allowHash: opts.allowHash ?? true })
    const loopbackHost = gen.oneOf("localhost", "127.0.0.1", "[::1]")
    const port = gen.oneOf(3000, 3454, 3455, 5173, 5747, 8080, gen.int(1024, 65535))
    const loopback = gen.map(gen.tuple(loopbackHost, port, pathArb), ([host, p, path]) => `http://${host}:${p}${path}`)
    if (opts.loopbackOnly) return loopback

    const remoteHost = gen.oneOf("example.com", "app.dezzi.dev", "cdn.local.test")
    const https = gen.map(gen.tuple(remoteHost, pathArb), ([host, path]) => `https://${host}${path}`)
    const candidates = [loopback, https]
    if (opts.includeUnsafe) {
      candidates.push(
        gen.oneOf(
          "javascript:alert(1)",
          "data:text/html,<script>1</script>",
          "file:///etc/passwd",
          "ms-msdt:/id",
          "applescript://com.apple.scripteditor",
          "shortcuts://run-shortcut?name=x",
          "about:blank",
        ),
      )
    }
    return gen.oneOf(candidates)
  },

  selector(opts = {}) {
    const maxDepth = opts.maxDepth ?? 4
    const allowEscaped = opts.escaped ?? true
    const allowAttrs = opts.attributes ?? true
    const allowPseudos = opts.pseudos ?? true
    const allowCombinators = opts.combinators ?? true

    const tag = gen.oneOf("div", "span", "button", "a", "section", "header", "main", "li", "p", "input", "svg")
    const id = gen.map(gen.oneOf("app", "root", "main", "nav-1", "hero_2"), (v) => `#${v}`)
    const plainClass = gen.map(gen.oneOf("flex", "grid", "p-4", "text-sm", "card", "btn-primary", "row_item"), (v) => `.${v}`)
    const escapedClass = gen.oneOf(".sm\\:px-4", ".md\\:grid-cols-2", ".w-\\[120px\\]", ".bg-blue-500\\/50", ".hover\\:text-white")
    const cls = allowEscaped ? gen.frequency([3, plainClass], [2, escapedClass]) : plainClass
    const attr = gen.oneOf("[data-testid=\"hero\"]", "[aria-label=\"Close\"]", "[role=\"dialog\"]", "[type=\"button\"]", "[disabled]")
    const pseudo = gen.oneOf(":first-child", ":last-child", ":nth-child(2)", ":not(.hidden)")

    const qualifiers = [cls]
    if (allowAttrs) qualifiers.push(attr)
    if (allowPseudos) qualifiers.push(pseudo)

    const compound = gen.map(
      gen.tuple(gen.oneOf(tag, id, cls), gen.array(gen.oneOf(qualifiers), 0, 2)),
      ([head, tail]) => `${head}${tail.join("")}`,
    )

    if (!allowCombinators || maxDepth <= 1) return compound
    const combinator = gen.oneOf(" ", " > ", " + ", " ~ ")
    return gen.map(
      gen.tuple(compound, gen.array(gen.tuple(combinator, compound), 0, maxDepth - 1)),
      ([first, rest]) => first + rest.map(([comb, part]) => `${comb}${part}`).join(""),
    )
  },

  commands(spec, minOrOpts, maxArg) {
    const cmdArb = normalizeCommandItemArb(spec)
    const { min, max } = parseLengthBounds(minOrOpts, maxArg, 0, 25)
    return createArbitrary({
      tag: CMD_SEQ_TAG,
      generateTree(rng, size) {
        const cap = Math.max(min, Math.min(max, min + Math.ceil(((max - min) * size) / 100)))
        const len = rng.int(min, cap)
        const trees = []
        for (let i = 0; i < len; i++) {
          trees.push(generateTreeFor(cmdArb, rng, size))
        }
        return commandSeqTree(trees, min)
      },
      shrink: (value) => shrinkCommands(value, (cmd) => cmdArb.shrink(cmd), min),
    })
  },

  commandSequence(spec, minOrOpts, maxArg) {
    return gen.commands(spec, minOrOpts, maxArg)
  },
}

export const arb = gen

export function sample(arbitrary, count = 10, seed) {
  if (!isArbitrary(arbitrary)) throw new TypeError("sample requires an arbitrary")
  const rng = createRng(seed)
  const out = []
  for (let i = 0; i < count; i++) {
    const size = Math.min(100, Math.floor((i * 100) / Math.max(1, count - 1)) + 1)
    out.push(arbitrary.generate(rng.fork(i), size))
  }
  return out
}

// --- Property runner (`forAll`) ---

function toFailureError(result, thrown) {
  if (thrown !== undefined) {
    return thrown instanceof Error ? thrown : new Error(String(thrown))
  }
  return new Error(`predicate returned ${String(result)}`)
}

function buildPropertyError({ name, seed, run, runs, original, minimal, shrinkSteps, cause }) {
  const label = name ? `Property "${name}" failed` : "Property failed"
  const lines = [
    `${label} on run ${run + 1}/${runs} (${formatSeed(seed)})`,
    `  counterexample: ${formatValue(minimal)}`,
  ]
  if (shrinkSteps > 0) {
    lines.push(`  shrunk in ${shrinkSteps} step${shrinkSteps === 1 ? "" : "s"} from: ${formatValue(original)}`)
  }
  lines.push(`  reason: ${cause.message}`)
  const err = new Error(lines.join("\n"), { cause })
  err.name = "PropertyError"
  err.seed = seed
  err.run = run
  err.counterexample = minimal
  err.original = original
  err.shrinkSteps = shrinkSteps
  return err
}

function shrinkTreeSync(initialTree, initialError, evalValue, { maxShrinks = 500, maxShrinkDepth = 200 } = {}) {
  let bestTree = initialTree
  let bestError = initialError
  let shrinkSteps = 0
  let evaluations = 0
  const tried = new Set()
  const initialKey = safeDataKey(bestTree.value)
  if (initialKey !== null) tried.add(initialKey)

  while (shrinkSteps < maxShrinkDepth && evaluations < maxShrinks) {
    let improved = false
    for (const candidate of bestTree.shrink()) {
      if (evaluations >= maxShrinks) break
      const key = safeDataKey(candidate.value)
      if (key !== null) {
        if (tried.has(key)) continue
        tried.add(key)
      }
      evaluations += 1
      const outcome = evalValue(candidate.value)
      if (outcome.async) {
        return shrinkTreeAsyncFrom(
          bestTree,
          bestError,
          candidate,
          outcome.promise,
          evalValue,
          { maxShrinks, maxShrinkDepth, shrinkSteps, evaluations, tried },
        )
      }
      if (!outcome.ok) {
        bestTree = candidate
        bestError = outcome.error
        shrinkSteps += 1
        improved = true
        break
      }
    }
    if (!improved) break
  }

  return { tree: bestTree, error: bestError, shrinkSteps }
}

async function shrinkTreeAsyncFrom(bestTree, bestError, pendingCandidate, pendingPromise, evalValue, state) {
  const { maxShrinks, maxShrinkDepth, tried } = state
  let { shrinkSteps, evaluations } = state

  if (pendingCandidate) {
    const outcome = await pendingPromise
    if (!outcome.ok) {
      bestTree = pendingCandidate
      bestError = outcome.error
      shrinkSteps += 1
    }
  }

  while (shrinkSteps < maxShrinkDepth && evaluations < maxShrinks) {
    let improved = false
    for (const candidate of bestTree.shrink()) {
      if (evaluations >= maxShrinks) break
      const key = safeDataKey(candidate.value)
      if (key !== null) {
        if (tried.has(key)) continue
        tried.add(key)
      }
      evaluations += 1
      const step = evalValue(candidate.value)
      const outcome = step.async ? await step.promise : step
      if (!outcome.ok) {
        bestTree = candidate
        bestError = outcome.error
        shrinkSteps += 1
        improved = true
        break
      }
    }
    if (!improved) break
  }

  return { tree: bestTree, error: bestError, shrinkSteps }
}

function evalPredicate(predicate, value, meta) {
  try {
    const result = predicate(value, meta)
    if (isThenable(result)) {
      const promise = Promise.resolve(result).then(
        (resolved) => (resolved === false ? { ok: false, error: toFailureError(false) } : { ok: true }),
        (thrown) => ({ ok: false, error: toFailureError(undefined, thrown) }),
      )
      return { async: true, promise }
    }
    if (result === false) return { async: false, ok: false, error: toFailureError(false) }
    return { async: false, ok: true }
  } catch (thrown) {
    return { async: false, ok: false, error: toFailureError(undefined, thrown) }
  }
}

export function forAll(first, second, third, fourth) {
  let name
  let arbitrary
  let predicate
  let options
  if (typeof first === "string") {
    name = first
    arbitrary = second
    predicate = third
    options = fourth ?? {}
  } else {
    arbitrary = first
    predicate = second
    options = third ?? {}
    name = options.name
  }

  if (!isArbitrary(arbitrary)) throw new TypeError("forAll requires an arbitrary generator")
  if (typeof predicate !== "function") throw new TypeError("forAll requires a predicate function")

  const runs = options.runs ?? 100
  const maxShrinks = options.maxShrinks ?? 500
  const seed = resolveSeed(options.seed)
  const rng = createRng(seed)

  const evalForShrink = (value) => evalPredicate(predicate, value, { run: -1, seed, shrinking: true })

  async function continueAsync(startRun, firstTree, firstPromise) {
    for (let run = startRun; run < runs; run++) {
      let tree
      let outcome
      if (run === startRun) {
        tree = firstTree
        outcome = await firstPromise
      } else {
        const size = Math.min(100, Math.floor((run * 100) / Math.max(1, runs - 1)) + 1)
        tree = generateTreeFor(arbitrary, rng.fork(run), size)
        const step = evalPredicate(predicate, tree.value, { run, seed, shrinking: false })
        outcome = step.async ? await step.promise : step
      }
      if (!outcome.ok) {
        const shrunk = await shrinkTreeAsyncFrom(
          tree,
          outcome.error,
          null,
          null,
          evalForShrink,
          { maxShrinks, maxShrinkDepth: 200, shrinkSteps: 0, evaluations: 0, tried: new Set(safeDataKey(tree.value) !== null ? [safeDataKey(tree.value)] : []) },
        )
        throw buildPropertyError({
          name,
          seed,
          run,
          runs,
          original: tree.value,
          minimal: shrunk.tree.value,
          shrinkSteps: shrunk.shrinkSteps,
          cause: shrunk.error,
        })
      }
    }
    return { ok: true, runs, seed, name }
  }

  for (let run = 0; run < runs; run++) {
    const size = Math.min(100, Math.floor((run * 100) / Math.max(1, runs - 1)) + 1)
    const tree = generateTreeFor(arbitrary, rng.fork(run), size)
    const outcome = evalPredicate(predicate, tree.value, { run, seed, shrinking: false })
    if (outcome.async) {
      return continueAsync(run, tree, outcome.promise)
    }
    if (!outcome.ok) {
      const shrunk = shrinkTreeSync(tree, outcome.error, evalForShrink, { maxShrinks })
      if (isThenable(shrunk)) {
        return shrunk.then((resolved) => {
          throw buildPropertyError({
            name,
            seed,
            run,
            runs,
            original: tree.value,
            minimal: resolved.tree.value,
            shrinkSteps: resolved.shrinkSteps,
            cause: resolved.error,
          })
        })
      }
      throw buildPropertyError({
        name,
        seed,
        run,
        runs,
        original: tree.value,
        minimal: shrunk.tree.value,
        shrinkSteps: shrunk.shrinkSteps,
        cause: shrunk.error,
      })
    }
  }

  return { ok: true, runs, seed, name }
}

// --- Stateful model-based testing (`checkStateMachine`) ---

function makeInitialState(initial) {
  if (typeof initial === "function") return initial()
  return safeClone(initial)
}

function buildStateMachineError({ name, seed, run, runs, originalSeq, minimalSeq, failStep, state, shrinkSteps, cause }) {
  const label = name ? `State machine "${name}" failed` : "State machine failed"
  const lines = [
    `${label} on run ${run + 1}/${runs} (${formatSeed(seed)})`,
    `  minimal sequence (${minimalSeq.length} step${minimalSeq.length === 1 ? "" : "s"}, failed at step ${failStep}):`,
  ]
  if (minimalSeq.length === 0) {
    lines.push("    (initial state violated invariant)")
  } else {
    minimalSeq.forEach((cmd, idx) => {
      lines.push(`    ${idx + 1}. ${formatValue(cmd, 200)}`)
    })
  }
  if (shrinkSteps > 0) {
    lines.push(`  shrunk from ${originalSeq.length} step${originalSeq.length === 1 ? "" : "s"} in ${shrinkSteps} shrink${shrinkSteps === 1 ? "" : "s"}`)
  }
  lines.push(`  state: ${formatValue(state, 240)}`)
  lines.push(`  reason: ${cause.message}`)
  const err = new Error(lines.join("\n"), { cause })
  err.name = "StateMachineError"
  err.seed = seed
  err.run = run
  err.commands = minimalSeq
  err.originalCommands = originalSeq
  err.failStep = failStep
  err.state = state
  err.shrinkSteps = shrinkSteps
  return err
}

function hasDescriptorHooks(commands) {
  return Array.isArray(commands) && commands.some(
    (c) => isPlainObject(c) && (
      typeof c.precondition === "function" ||
      typeof c.when === "function" ||
      typeof c.canRun === "function" ||
      typeof c.apply === "function" ||
      typeof c.run === "function"
    ),
  )
}

export function checkStateMachine(first, second) {
  const spec = typeof first === "string" ? { ...second, name: first } : (first ?? {})
  const {
    name,
    initial,
    setup,
    teardown,
    commands,
    apply,
    invariant = () => true,
    precondition,
    runs = 80,
    maxSteps = 25,
    minSteps = 1,
    seed: explicitSeed,
    maxShrinks = 500,
  } = spec

  const stateFactory = initial !== undefined ? initial : setup
  if (stateFactory === undefined) throw new TypeError("checkStateMachine requires `initial` (or `setup`)")
  if (commands === undefined) throw new TypeError("checkStateMachine requires `commands`")

  const descriptorsMode = hasDescriptorHooks(commands)
  if (!apply && !descriptorsMode) {
    throw new TypeError("checkStateMachine requires `apply(state, cmd)`")
  }

  const seed = resolveSeed(explicitSeed)
  const rng = createRng(seed)

  const descriptorEntries = descriptorsMode
    ? commands.map((entry, idx) => ({
        index: idx,
        weight: typeof entry.weight === "number" ? entry.weight : 1,
        arb: toCommandArb(entry),
        precondition: entry.precondition ?? entry.when ?? entry.canRun ?? null,
        apply: entry.apply ?? entry.run ?? apply,
      }))
    : null

  const staticCmdArb = !descriptorsMode && typeof commands !== "function" && !(isArbitrary(commands) && commands[CMD_SEQ_TAG])
    ? normalizeCommandItemArb(commands)
    : null

  function runApply(state, item, stepIndex) {
    const cmd = safeClone(descriptorsMode ? item.cmd : item)
    const fn = descriptorsMode ? descriptorEntries[item.descIndex].apply : apply
    const next = fn(state, cmd, stepIndex)
    return { next, cmd }
  }

  function checkPrecondition(state, item) {
    const cmd = descriptorsMode ? item.cmd : item
    if (descriptorsMode) {
      const guard = descriptorEntries[item.descIndex].precondition
      if (guard && !guard(state, cmd)) return false
    }
    if (precondition && !precondition(state, cmd)) return false
    return true
  }

  function unwrapItems(items) {
    return descriptorsMode ? items.map((x) => x.cmd) : items
  }

  function replaySync(items) {
    let state
    try {
      state = makeInitialState(stateFactory)
    } catch (thrown) {
      return { async: false, ok: false, failStep: 0, state: undefined, error: toFailureError(undefined, thrown) }
    }
    if (isThenable(state)) {
      return { async: true, promise: replayAsyncFromInit(state, items) }
    }

    const history = []
    try {
      const initCheck = invariant(state, { step: 0, command: undefined, history })
      if (isThenable(initCheck)) {
        return { async: true, promise: replayAsyncFromStep(state, items, 0, initCheck, history) }
      }
      if (initCheck === false) {
        return finishTeardownSync(state, { async: false, ok: false, failStep: 0, state, error: new Error("invariant returned false on initial state") })
      }
    } catch (thrown) {
      return finishTeardownSync(state, { async: false, ok: false, failStep: 0, state, error: toFailureError(undefined, thrown) })
    }

    for (let i = 0; i < items.length; i++) {
      if (!checkPrecondition(state, items[i])) {
        return finishTeardownSync(state, { async: false, ok: true, invalid: true, steps: i })
      }
      let applied
      try {
        applied = runApply(state, items[i], i)
      } catch (thrown) {
        return finishTeardownSync(state, { async: false, ok: false, failStep: i + 1, state, error: toFailureError(undefined, thrown) })
      }
      if (isThenable(applied.next)) {
        return { async: true, promise: replayAsyncAfterApply(state, items, i, applied.cmd, applied.next, history) }
      }
      if (applied.next !== undefined) state = applied.next
      history.push(applied.cmd)

      try {
        const inv = invariant(state, { step: i + 1, command: applied.cmd, history })
        if (isThenable(inv)) {
          return { async: true, promise: replayAsyncAfterInvariant(state, items, i, inv, history) }
        }
        if (inv === false) {
          return finishTeardownSync(state, { async: false, ok: false, failStep: i + 1, state, error: new Error(`invariant returned false after step ${i + 1}`) })
        }
      } catch (thrown) {
        return finishTeardownSync(state, { async: false, ok: false, failStep: i + 1, state, error: toFailureError(undefined, thrown) })
      }
    }

    return finishTeardownSync(state, { async: false, ok: true, steps: items.length })
  }

  function finishTeardownSync(state, outcome) {
    if (!teardown) return outcome
    try {
      const done = teardown(state)
      if (isThenable(done)) {
        return { async: true, promise: Promise.resolve(done).then(() => outcome) }
      }
    } catch {
      // Teardown errors should not mask the failing counterexample.
    }
    return outcome
  }

  async function finishTeardownAsync(state, outcome) {
    if (teardown) {
      try {
        await teardown(state)
      } catch {
        // Teardown errors should not mask the failing counterexample.
      }
    }
    return outcome
  }

  async function replayAsyncFromInit(statePromise, items) {
    let state
    try {
      state = await statePromise
    } catch (thrown) {
      return { ok: false, failStep: 0, state: undefined, error: toFailureError(undefined, thrown) }
    }
    const history = []
    try {
      const initCheck = await invariant(state, { step: 0, command: undefined, history })
      if (initCheck === false) {
        return finishTeardownAsync(state, { ok: false, failStep: 0, state, error: new Error("invariant returned false on initial state") })
      }
    } catch (thrown) {
      return finishTeardownAsync(state, { ok: false, failStep: 0, state, error: toFailureError(undefined, thrown) })
    }
    return replayAsyncLoop(state, items, 0, history)
  }

  async function replayAsyncFromStep(state, items, startIdx, initCheckPromise, history) {
    try {
      const initCheck = await initCheckPromise
      if (initCheck === false) {
        return finishTeardownAsync(state, { ok: false, failStep: 0, state, error: new Error("invariant returned false on initial state") })
      }
    } catch (thrown) {
      return finishTeardownAsync(state, { ok: false, failStep: 0, state, error: toFailureError(undefined, thrown) })
    }
    return replayAsyncLoop(state, items, startIdx, history)
  }

  async function replayAsyncAfterApply(state, items, index, cmd, nextPromise, history) {
    try {
      const next = await nextPromise
      if (next !== undefined) state = next
    } catch (thrown) {
      return finishTeardownAsync(state, { ok: false, failStep: index + 1, state, error: toFailureError(undefined, thrown) })
    }
    history.push(cmd)
    try {
      const inv = await invariant(state, { step: index + 1, command: cmd, history })
      if (inv === false) {
        return finishTeardownAsync(state, { ok: false, failStep: index + 1, state, error: new Error(`invariant returned false after step ${index + 1}`) })
      }
    } catch (thrown) {
      return finishTeardownAsync(state, { ok: false, failStep: index + 1, state, error: toFailureError(undefined, thrown) })
    }
    return replayAsyncLoop(state, items, index + 1, history)
  }

  async function replayAsyncAfterInvariant(state, items, index, invPromise, history) {
    try {
      const inv = await invPromise
      if (inv === false) {
        return finishTeardownAsync(state, { ok: false, failStep: index + 1, state, error: new Error(`invariant returned false after step ${index + 1}`) })
      }
    } catch (thrown) {
      return finishTeardownAsync(state, { ok: false, failStep: index + 1, state, error: toFailureError(undefined, thrown) })
    }
    return replayAsyncLoop(state, items, index + 1, history)
  }

  async function replayAsyncLoop(state, items, startIdx, history) {
    for (let i = startIdx; i < items.length; i++) {
      if (!checkPrecondition(state, items[i])) {
        return finishTeardownAsync(state, { ok: true, invalid: true, steps: i })
      }
      let applied
      try {
        applied = runApply(state, items[i], i)
        const next = await applied.next
        if (next !== undefined) state = next
      } catch (thrown) {
        return finishTeardownAsync(state, { ok: false, failStep: i + 1, state, error: toFailureError(undefined, thrown) })
      }
      history.push(applied.cmd)
      try {
        const inv = await invariant(state, { step: i + 1, command: applied.cmd, history })
        if (inv === false) {
          return finishTeardownAsync(state, { ok: false, failStep: i + 1, state, error: new Error(`invariant returned false after step ${i + 1}`) })
        }
      } catch (thrown) {
        return finishTeardownAsync(state, { ok: false, failStep: i + 1, state, error: toFailureError(undefined, thrown) })
      }
    }
    return finishTeardownAsync(state, { ok: true, steps: items.length })
  }

  function pickWeightedDescriptor(enabled, runRng) {
    const total = enabled.reduce((s, e) => s + e.weight, 0)
    let roll = runRng.float(0, total)
    for (const entry of enabled) {
      roll -= entry.weight
      if (roll < 0) return entry
    }
    return enabled[enabled.length - 1]
  }

  // Generate a run sequence synchronously when possible, switching to async for async state/apply.
  function generateAndRunSync(run, runRng, size) {
    if (isArbitrary(commands) && commands[CMD_SEQ_TAG]) {
      const seqTree = generateTreeFor(commands, runRng, size)
      const outcome = replaySync(seqTree.value)
      return { seqTree, outcome }
    }
    if (staticCmdArb && !precondition) {
      const count = runRng.int(minSteps, maxSteps)
      const itemTrees = []
      for (let i = 0; i < count; i++) itemTrees.push(generateTreeFor(staticCmdArb, runRng, size))
      const seqTree = commandSeqTree(itemTrees, 0)
      const outcome = replaySync(seqTree.value)
      return { seqTree, outcome }
    }
    // State-dependent generation (descriptors with preconditions, dynamic function, or top-level precondition).
    let state
    try {
      state = makeInitialState(stateFactory)
    } catch (thrown) {
      return { seqTree: commandSeqTree([], 0), outcome: { async: false, ok: false, failStep: 0, state: undefined, error: toFailureError(undefined, thrown) } }
    }
    if (isThenable(state)) {
      return { async: true, promise: generateAndRunAsync(run, runRng, size, state) }
    }

    const history = []
    const itemTrees = []
    try {
      const initCheck = invariant(state, { step: 0, command: undefined, history })
      if (isThenable(initCheck)) {
        return { async: true, promise: generateAndRunAsyncAfterInit(state, initCheck, runRng, size, history, itemTrees) }
      }
      if (initCheck === false) {
        return { seqTree: commandSeqTree([], 0), outcome: finishTeardownSync(state, { async: false, ok: false, failStep: 0, state, error: new Error("invariant returned false on initial state") }) }
      }
    } catch (thrown) {
      return { seqTree: commandSeqTree([], 0), outcome: finishTeardownSync(state, { async: false, ok: false, failStep: 0, state, error: toFailureError(undefined, thrown) }) }
    }

    const targetSteps = runRng.int(minSteps, maxSteps)
    for (let step = 0; step < targetSteps; step++) {
      const nextTree = generateOneDynamic(state, runRng, size, step)
      if (!nextTree) break
      itemTrees.push(nextTree)
      let applied
      try {
        applied = runApply(state, nextTree.value, step)
      } catch (thrown) {
        return {
          seqTree: commandSeqTree(itemTrees, 0),
          outcome: finishTeardownSync(state, { async: false, ok: false, failStep: step + 1, state, error: toFailureError(undefined, thrown) }),
        }
      }
      if (isThenable(applied.next)) {
        return {
          async: true,
          promise: generateAndRunAsyncAfterApply(state, applied.cmd, applied.next, step, targetSteps, runRng, size, history, itemTrees),
        }
      }
      if (applied.next !== undefined) state = applied.next
      history.push(applied.cmd)

      try {
        const inv = invariant(state, { step: step + 1, command: applied.cmd, history })
        if (isThenable(inv)) {
          return {
            async: true,
            promise: generateAndRunAsyncAfterInv(state, inv, step, targetSteps, runRng, size, history, itemTrees),
          }
        }
        if (inv === false) {
          return {
            seqTree: commandSeqTree(itemTrees, 0),
            outcome: finishTeardownSync(state, { async: false, ok: false, failStep: step + 1, state, error: new Error(`invariant returned false after step ${step + 1}`) }),
          }
        }
      } catch (thrown) {
        return {
          seqTree: commandSeqTree(itemTrees, 0),
          outcome: finishTeardownSync(state, { async: false, ok: false, failStep: step + 1, state, error: toFailureError(undefined, thrown) }),
        }
      }
    }
    return { seqTree: commandSeqTree(itemTrees, 0), outcome: finishTeardownSync(state, { async: false, ok: true, steps: itemTrees.length }) }
  }

  function generateOneDynamic(state, runRng, size, step) {
    if (descriptorsMode) {
      const enabled = descriptorEntries.filter((d) => !d.precondition || d.precondition(state))
      if (enabled.length === 0) return null
      for (let attempt = 0; attempt < 24; attempt++) {
        const desc = pickWeightedDescriptor(enabled, runRng)
        const cmdTree = generateTreeFor(desc.arb, runRng, size)
        const wrapped = treeMap(cmdTree, (cmd) => ({ descIndex: desc.index, cmd }))
        if (!precondition || precondition(state, wrapped.value.cmd)) return wrapped
      }
      return null
    }
    if (typeof commands === "function") {
      const raw = commands(state, runRng, step)
      if (raw === null || raw === undefined) return null
      if (raw && typeof raw === "object" && "value" in raw && typeof raw.shrink === "function") return raw
      return valueToTree(raw, shrink)
    }
    for (let attempt = 0; attempt < 24; attempt++) {
      const cmdTree = generateTreeFor(staticCmdArb, runRng, size)
      if (!precondition || precondition(state, cmdTree.value)) return cmdTree
    }
    return null
  }

  async function generateAndRunAsync(run, runRng, size, statePromise) {
    let state
    try {
      state = await statePromise
    } catch (thrown) {
      return { seqTree: commandSeqTree([], 0), outcome: { ok: false, failStep: 0, state: undefined, error: toFailureError(undefined, thrown) } }
    }
    const history = []
    const itemTrees = []
    try {
      const initCheck = await invariant(state, { step: 0, command: undefined, history })
      if (initCheck === false) {
        return { seqTree: commandSeqTree([], 0), outcome: await finishTeardownAsync(state, { ok: false, failStep: 0, state, error: new Error("invariant returned false on initial state") }) }
      }
    } catch (thrown) {
      return { seqTree: commandSeqTree([], 0), outcome: await finishTeardownAsync(state, { ok: false, failStep: 0, state, error: toFailureError(undefined, thrown) }) }
    }
    return generateAndRunAsyncLoop(state, 0, runRng.int(minSteps, maxSteps), runRng, size, history, itemTrees)
  }

  async function generateAndRunAsyncAfterInit(state, initCheckPromise, runRng, size, history, itemTrees) {
    try {
      const initCheck = await initCheckPromise
      if (initCheck === false) {
        return { seqTree: commandSeqTree([], 0), outcome: await finishTeardownAsync(state, { ok: false, failStep: 0, state, error: new Error("invariant returned false on initial state") }) }
      }
    } catch (thrown) {
      return { seqTree: commandSeqTree([], 0), outcome: await finishTeardownAsync(state, { ok: false, failStep: 0, state, error: toFailureError(undefined, thrown) }) }
    }
    return generateAndRunAsyncLoop(state, 0, runRng.int(minSteps, maxSteps), runRng, size, history, itemTrees)
  }

  async function generateAndRunAsyncAfterApply(state, cmd, nextPromise, step, targetSteps, runRng, size, history, itemTrees) {
    try {
      const next = await nextPromise
      if (next !== undefined) state = next
    } catch (thrown) {
      return {
        seqTree: commandSeqTree(itemTrees, 0),
        outcome: await finishTeardownAsync(state, { ok: false, failStep: step + 1, state, error: toFailureError(undefined, thrown) }),
      }
    }
    history.push(cmd)
    try {
      const inv = await invariant(state, { step: step + 1, command: cmd, history })
      if (inv === false) {
        return {
          seqTree: commandSeqTree(itemTrees, 0),
          outcome: await finishTeardownAsync(state, { ok: false, failStep: step + 1, state, error: new Error(`invariant returned false after step ${step + 1}`) }),
        }
      }
    } catch (thrown) {
      return {
        seqTree: commandSeqTree(itemTrees, 0),
        outcome: await finishTeardownAsync(state, { ok: false, failStep: step + 1, state, error: toFailureError(undefined, thrown) }),
      }
    }
    return generateAndRunAsyncLoop(state, step + 1, targetSteps, runRng, size, history, itemTrees)
  }

  async function generateAndRunAsyncAfterInv(state, invPromise, step, targetSteps, runRng, size, history, itemTrees) {
    try {
      const inv = await invPromise
      if (inv === false) {
        return {
          seqTree: commandSeqTree(itemTrees, 0),
          outcome: await finishTeardownAsync(state, { ok: false, failStep: step + 1, state, error: new Error(`invariant returned false after step ${step + 1}`) }),
        }
      }
    } catch (thrown) {
      return {
        seqTree: commandSeqTree(itemTrees, 0),
        outcome: await finishTeardownAsync(state, { ok: false, failStep: step + 1, state, error: toFailureError(undefined, thrown) }),
      }
    }
    return generateAndRunAsyncLoop(state, step + 1, targetSteps, runRng, size, history, itemTrees)
  }

  async function generateAndRunAsyncLoop(state, startStep, targetSteps, runRng, size, history, itemTrees) {
    for (let step = startStep; step < targetSteps; step++) {
      const nextTree = generateOneDynamic(state, runRng, size, step)
      if (!nextTree) break
      itemTrees.push(nextTree)
      let applied
      try {
        applied = runApply(state, nextTree.value, step)
        const next = await applied.next
        if (next !== undefined) state = next
      } catch (thrown) {
        return {
          seqTree: commandSeqTree(itemTrees, 0),
          outcome: await finishTeardownAsync(state, { ok: false, failStep: step + 1, state, error: toFailureError(undefined, thrown) }),
        }
      }
      history.push(applied.cmd)
      try {
        const inv = await invariant(state, { step: step + 1, command: applied.cmd, history })
        if (inv === false) {
          return {
            seqTree: commandSeqTree(itemTrees, 0),
            outcome: await finishTeardownAsync(state, { ok: false, failStep: step + 1, state, error: new Error(`invariant returned false after step ${step + 1}`) }),
          }
        }
      } catch (thrown) {
        return {
          seqTree: commandSeqTree(itemTrees, 0),
          outcome: await finishTeardownAsync(state, { ok: false, failStep: step + 1, state, error: toFailureError(undefined, thrown) }),
        }
      }
    }
    return { seqTree: commandSeqTree(itemTrees, 0), outcome: await finishTeardownAsync(state, { ok: true, steps: itemTrees.length }) }
  }

  // Wrap command sequence shrinking so we preserve failStep and failing state cleanly.
  function truncateTreeToFailStep(seqTree, failStep) {
    if (failStep >= seqTree.value.length) return seqTree
    if (typeof seqTree.truncate === "function") return seqTree.truncate(failStep)
    const truncated = seqTree.value.slice(0, failStep)
    return commandSeqTree(truncated.map((item) => valueToTree(item, shrink)), 0)
  }

  function shrinkSequenceSync(seqTree, outcome, run) {
    let bestOutcome = outcome
    const startTree = outcome.failStep < seqTree.value.length
      ? truncateTreeToFailStep(seqTree, outcome.failStep)
      : seqTree
    const evalCandidate = (candidateItems) => {
      const res = replaySync(candidateItems)
      if (res.async) {
        return {
          async: true,
          promise: res.promise.then((resolved) => {
            if (!resolved.ok) bestOutcome = resolved
            return resolved
          }),
        }
      }
      if (!res.ok) bestOutcome = res
      return res
    }
    const shrunk = shrinkTreeSync(startTree, outcome.error, evalCandidate, { maxShrinks })
    if (isThenable(shrunk)) {
      return shrunk.then((resolved) => {
        throw buildStateMachineError({
          name,
          seed,
          run,
          runs,
          originalSeq: unwrapItems(seqTree.value),
          minimalSeq: unwrapItems(resolved.tree.value),
          failStep: bestOutcome.failStep,
          state: bestOutcome.state,
          shrinkSteps: resolved.shrinkSteps + (outcome.failStep < seqTree.value.length ? 1 : 0),
          cause: resolved.error,
        })
      })
    }
    throw buildStateMachineError({
      name,
      seed,
      run,
      runs,
      originalSeq: unwrapItems(seqTree.value),
      minimalSeq: unwrapItems(shrunk.tree.value),
      failStep: bestOutcome.failStep,
      state: bestOutcome.state,
      shrinkSteps: shrunk.shrinkSteps + (outcome.failStep < seqTree.value.length ? 1 : 0),
      cause: shrunk.error,
    })
  }

  async function shrinkSequenceAsync(seqTree, outcome, run) {
    let bestOutcome = outcome
    const startTree = outcome.failStep < seqTree.value.length
      ? truncateTreeToFailStep(seqTree, outcome.failStep)
      : seqTree
    const evalCandidate = (candidateItems) => {
      const res = replaySync(candidateItems)
      if (res.async) {
        return {
          async: true,
          promise: res.promise.then((resolved) => {
            if (!resolved.ok) bestOutcome = resolved
            return resolved
          }),
        }
      }
      if (!res.ok) bestOutcome = res
      return res
    }
    const initKey = safeDataKey(startTree.value)
    const shrunk = await shrinkTreeAsyncFrom(
      startTree,
      outcome.error,
      null,
      null,
      evalCandidate,
      { maxShrinks, maxShrinkDepth: 200, shrinkSteps: 0, evaluations: 0, tried: new Set(initKey !== null ? [initKey] : []) },
    )
    throw buildStateMachineError({
      name,
      seed,
      run,
      runs,
      originalSeq: unwrapItems(seqTree.value),
      minimalSeq: unwrapItems(shrunk.tree.value),
      failStep: bestOutcome.failStep,
      state: bestOutcome.state,
      shrinkSteps: shrunk.shrinkSteps + (outcome.failStep < seqTree.value.length ? 1 : 0),
      cause: shrunk.error,
    })
  }

  let totalSteps = 0

  async function continueAsync(startRun, firstPending) {
    for (let run = startRun; run < runs; run++) {
      let result
      if (run === startRun) {
        result = await firstPending
      } else {
        const size = Math.min(100, Math.floor((run * 100) / Math.max(1, runs - 1)) + 1)
        const step = generateAndRunSync(run, rng.fork(run), size)
        if (step.async) {
          result = await step.promise
        } else if (step.outcome.async) {
          result = { seqTree: step.seqTree, outcome: await step.outcome.promise }
        } else {
          result = step
        }
      }
      if (!result.outcome.ok) {
        return shrinkSequenceAsync(result.seqTree, result.outcome, run)
      }
      totalSteps += result.outcome.steps ?? 0
    }
    return { ok: true, runs, totalSteps, seed, name }
  }

  for (let run = 0; run < runs; run++) {
    const size = Math.min(100, Math.floor((run * 100) / Math.max(1, runs - 1)) + 1)
    const step = generateAndRunSync(run, rng.fork(run), size)
    if (step.async) {
      return continueAsync(run, step.promise)
    }
    if (step.outcome.async) {
      return continueAsync(run, step.outcome.promise.then((outcome) => ({ seqTree: step.seqTree, outcome })))
    }
    if (!step.outcome.ok) {
      const maybePromise = shrinkSequenceSync(step.seqTree, step.outcome, run)
      if (isThenable(maybePromise)) return maybePromise
    }
    totalSteps += step.outcome.steps ?? 0
  }

  return { ok: true, runs, totalSteps, seed, name }
}

// --- Exhaustive bounded BFS FSM model checker (`modelCheckFSM` / `modelCheckBfs`) ---

function reconstructTrace(node) {
  const path = []
  const states = []
  let cursor = node
  while (cursor !== null) {
    states.push(cursor.state)
    if (cursor.parent !== null) path.push(cursor.action)
    cursor = cursor.parent
  }
  path.reverse()
  states.reverse()
  return { path, states }
}

function buildFsmError({ name, path, states, statesExplored, transitionsExplored, cause }) {
  const label = name ? `FSM "${name}" invariant violated` : "FSM invariant violated"
  const lines = [
    `${label} (shortest counterexample length: ${path.length}, explored ${statesExplored} states / ${transitionsExplored} transitions)`,
    `  reason: ${cause.message}`,
    "  trace:",
    `    0. initial: ${formatValue(states[0], 200)}`,
  ]
  for (let i = 0; i < path.length; i++) {
    const nextState = i + 1 < states.length ? formatValue(states[i + 1], 200) : "(step threw)"
    lines.push(`    ${i + 1}. --[${formatValue(path[i], 120)}]--> ${nextState}`)
  }
  const err = new Error(lines.join("\n"), { cause })
  err.name = "ModelCheckError"
  err.path = path
  err.counterexamplePath = path
  err.trace = states
  err.state = states[states.length - 1]
  err.statesExplored = statesExplored
  err.transitionsExplored = transitionsExplored
  return err
}

function runModelCheck(spec, defaultMaxStates) {
  const {
    name,
    initial,
    init,
    initials,
    actions,
    step,
    encode = canonicalStringify,
    invariant,
    transitionInvariant,
    maxStates = defaultMaxStates,
    failOnTruncate = false,
    throwOnFail = true,
  } = spec

  const hasInitial = initial !== undefined || init !== undefined || Array.isArray(initials)
  if (!hasInitial) throw new TypeError("modelCheckFSM requires `initial` (or `init`)")
  if (actions === undefined) throw new TypeError("modelCheckFSM requires `actions`")
  if (typeof step !== "function") throw new TypeError("modelCheckFSM requires `step(state, action)`")
  if (typeof invariant !== "function" && typeof transitionInvariant !== "function") {
    throw new TypeError("modelCheckFSM requires `invariant(state)` (or `transitionInvariant`)")
  }

  const startStates = Array.isArray(initials)
    ? initials.map((s) => (typeof s === "function" ? s() : s))
    : [typeof (initial ?? init) === "function" ? (initial ?? init)() : (initial ?? init)]

  const visited = new Set()
  const queue = []
  let head = 0
  let transitionsExplored = 0
  let maxDepth = 0
  let truncated = false
  const needsCtx = typeof invariant === "function" && invariant.length >= 2

  const fail = (path, states, cause) => {
    const err = buildFsmError({
      name,
      path,
      states,
      statesExplored: visited.size,
      transitionsExplored,
      cause,
    })
    if (throwOnFail) throw err
    return {
      ok: false,
      proved: false,
      truncated: false,
      statesExplored: visited.size,
      transitionsExplored,
      maxDepth,
      visited: visited.size,
      counterexamplePath: path,
      failingState: states[states.length - 1],
      error: err,
    }
  }

  for (const startState of startStates) {
    const key = encode(startState)
    if (visited.has(key)) continue
    if (visited.size >= maxStates) {
      truncated = true
      break
    }
    visited.add(key)
    const node = { state: startState, key, parent: null, action: undefined, depth: 0 }
    if (invariant) {
      try {
        const ok = needsCtx
          ? invariant(startState, { path: [], prevState: undefined, action: undefined, depth: 0 })
          : invariant(startState)
        if (ok === false) return fail([], [startState], new Error("invariant returned false on initial state"))
      } catch (thrown) {
        return fail([], [startState], toFailureError(undefined, thrown))
      }
    }
    queue.push(node)
  }

  outer: while (head < queue.length && !truncated) {
    const node = queue[head++]
    const enabled = typeof actions === "function" ? actions(node.state) : actions
    for (const action of enabled) {
      let nextState
      try {
        nextState = step(node.state, action)
      } catch (thrown) {
        const trace = reconstructTrace(node)
        return fail(trace.path.concat([action]), trace.states, toFailureError(undefined, thrown))
      }
      if (nextState === undefined) continue
      transitionsExplored += 1

      if (transitionInvariant) {
        try {
          const trace = transitionInvariant.length >= 4 ? reconstructTrace(node) : null
          const ok = trace
            ? transitionInvariant(node.state, action, nextState, trace.path.concat([action]))
            : transitionInvariant(node.state, action, nextState)
          if (ok === false) {
            const full = trace ?? reconstructTrace(node)
            return fail(
              full.path.concat([action]),
              full.states.concat([nextState]),
              new Error(`transitionInvariant returned false on action ${formatValue(action, 120)}`),
            )
          }
        } catch (thrown) {
          const full = reconstructTrace(node)
          return fail(full.path.concat([action]), full.states.concat([nextState]), toFailureError(undefined, thrown))
        }
      }

      const nextKey = encode(nextState)
      if (visited.has(nextKey)) continue
      if (visited.size >= maxStates) {
        truncated = true
        break outer
      }

      visited.add(nextKey)
      const depth = node.depth + 1
      if (depth > maxDepth) maxDepth = depth
      const child = { state: nextState, key: nextKey, parent: node, action, depth }

      if (invariant) {
        try {
          const ok = needsCtx
            ? invariant(nextState, {
                path: reconstructTrace(child).path,
                prevState: node.state,
                action,
                depth,
              })
            : invariant(nextState)
          if (ok === false) {
            const full = reconstructTrace(child)
            return fail(full.path, full.states, new Error(`invariant returned false after action ${formatValue(action, 120)}`))
          }
        } catch (thrown) {
          const full = reconstructTrace(child)
          return fail(full.path, full.states, toFailureError(undefined, thrown))
        }
      }

      queue.push(child)
    }
  }

  if (truncated && failOnTruncate) {
    const label = name ? `FSM "${name}"` : "FSM"
    const err = new Error(`${label} exceeded maxStates (${maxStates}) without exhausting state space (${transitionsExplored} transitions explored)`)
    err.statesExplored = visited.size
    err.transitionsExplored = transitionsExplored
    err.truncated = true
    throw err
  }

  return {
    ok: true,
    proved: !truncated,
    truncated,
    statesExplored: visited.size,
    transitionsExplored,
    maxDepth,
    visited: visited.size,
    counterexamplePath: null,
  }
}

export function modelCheckFSM(first, second) {
  const spec = typeof first === "string" ? { ...second, name: first } : (first ?? {})
  return runModelCheck(spec, 5000)
}

export function modelCheckBfs(first, second) {
  const spec = typeof first === "string" ? { ...second, name: first } : (first ?? {})
  return runModelCheck(spec, 10000)
}

// --- Test suite runner compatible with `test/run.mjs` ---

function indentError(error) {
  const text = error instanceof Error ? error.message : String(error)
  return text.split("\n").map((line) => `       ${line}`).join("\n")
}

export function createSuite(title = "") {
  let passed = 0
  let failed = 0
  const pending = []
  if (title) console.log(title)

  const recordPass = (name) => {
    passed += 1
    console.log(`  ok   ${name}`)
    return true
  }

  const recordFail = (name, error) => {
    failed += 1
    console.log(`  FAIL ${name}\n${indentError(error)}`)
    return false
  }

  function section(heading) {
    console.log(`\n${heading}`)
  }

  function check(name, fn) {
    try {
      const result = fn()
      if (isThenable(result)) {
        const tracked = Promise.resolve(result).then(
          () => recordPass(name),
          (error) => recordFail(name, error),
        )
        pending.push(tracked)
        return tracked
      }
      return recordPass(name)
    } catch (error) {
      return recordFail(name, error)
    }
  }

  function finish({ exit = true } = {}) {
    const summarize = () => {
      console.log(`\n${passed} passed, ${failed} failed`)
      if (exit && typeof process !== "undefined") {
        process.exitCode = failed > 0 ? 1 : 0
      }
      return { passed, failed, ok: failed === 0 }
    }
    if (pending.length === 0) return summarize()
    return Promise.all(pending).then(summarize)
  }

  return {
    section,
    check,
    test: check,
    finish,
    done: finish,
    counts: () => ({ passed, failed }),
  }
}
