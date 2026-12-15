/**
 * Every ink-and-fill pair the chrome renders, measured, in both themes.
 *
 * THIS SUITE EXISTS BECAUSE THE OTHER COLOUR TESTS CANNOT CATCH THE BUG THAT
 * KEEPS HAPPENING.
 *
 * The palette has shipped the same failure twice. `onAccent` was near-black,
 * five rules paired it with a pale semantic fill, and the pairing was right.
 * The accent later moved to Figma's blues and `onAccent` correctly became white
 * in both themes — at which point those five rules were putting white on a pale
 * coral at 2.31:1, and the suite stayed green. Three of them carried a comment
 * naming 2.31:1 as the bug they had already fixed. The second time, the measure
 * badge went to 2.68:1 the same way and was found by hand, weeks later.
 *
 * Every guard that missed it named a ROLE: "is `onSemantic` still `#1a1a1a`",
 * which stays true while the thing it is painted on moves out from under it. A
 * role is half a pair, and contrast is a property of the pair.
 *
 * So this asks the rendered question instead, over the compiled stylesheet: for
 * every rule that sets both an ink and a fill, what is the ratio, in each
 * theme? It needs no list of roles to watch and no one to remember to add to
 * it. A rule written next month is measured the day it is written.
 *
 * ## The floors, and the one judgement in here
 *
 * 4.5:1 for anything that can hold a word (WCAG 1.4.3) and 3:1 for a surface
 * that only ever holds a mark (1.4.11). `GLYPH_ONLY` below is the whole of the
 * second set, and every entry names the control and why it can hold no text —
 * because "call it a glyph" is exactly how a label gets quietly exempted.
 *
 * ## What it does not see
 *
 * A rule that inherits its ground. That is not a gap for this bug class — every
 * instance of it has been a rule setting both halves — but `UNRESOLVABLE_CAP`
 * keeps the unchecked set from growing silently.
 */

import assert from "node:assert/strict"
import { build } from "esbuild"

import { PACKAGE_DIR } from "./host.mjs"
import { cascadeSweep, over, parseColor, ratio, sweep, themeBlock } from "../tools/contrast.mjs"

let passed = 0
let failed = 0
const check = (name, fn) => {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

const bundled = await build({
  stdin: {
    contents: `export { shellCss } from "./src/core/css"; export { ACCENT_COLORS, ACCENT_SETS, DEFAULT_ACCENT, accentDeclarations } from "./src/core/tokens"`,
    resolveDir: PACKAGE_DIR,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
})
const { shellCss, ACCENT_COLORS, ACCENT_SETS, DEFAULT_ACCENT, accentDeclarations } = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
)

/**
 * Surfaces that can only ever hold a mark, and therefore owe 3:1 not 4.5:1.
 *
 * Each one is a control whose content is built by `icon()` and which has no
 * text node anywhere in it. Adding a row here is a claim about the DOM, so it
 * is worth checking the builder before you make one: if a label can ever land
 * on the surface, the surface owes 4.5 and this list is how it stops being
 * asked for it.
 */
const GLYPH_ONLY = [
  /*
   * `.de-tool` in every variant and state. It is the chrome's square icon
   * button — the toolbar's tools, the panels' toggles, the commit mark — and
   * `toolbar.ts` builds its content with `icon()` and nothing else. What a
   * reader gets is the `aria-label`; no code path puts a word inside one.
   *
   * Matched as a family rather than state by state, because the previous list
   * named three exact selectors and the sweep then reported `:hover` and
   * `--commit` as failures the moment it started seeing the whole sheet. A
   * per-state list of a control that has six states is a list that is wrong
   * every time somebody adds the seventh.
   */
  /(^|\s)\.de-tool\b/,
  // The 18px icon plate in a 24px row — eye, lock, bin, rename. Same argument:
  // `icon()` only, and its name is on the `aria-label`.
  /(^|\s)\.de-mini\b/,
]

/**
 * Pairs that fail a floor and are allowed to, each with the argument.
 *
 * This list is the dangerous one, so it is short, every row carries its reason
 * in the code rather than in a commit message, and the case below caps it. An
 * exemption is a promise that the ratio is not the whole story; a promise
 * nobody can read is just a suppressed test.
 */
const EXEMPT = [
  {
    probe: /^\.de-ann-(marker|index)$/,
    why:
      "The fill is a colour the USER picked from seven Apple system hues, so no " +
      "ink clears 4.5:1 on all of them — white on #FFCC00 is 1.4:1 at any weight. " +
      "`tokens.ts` argues this at `onUserColor` and `css/annotations.ts` carries " +
      "it with a 1px contact shadow on the glyph rather than by bending the " +
      "palette. The content is a numeral on a map pin, the pattern white is " +
      "designed against.",
  },
]

/**
 * Combinations the cascaded sweep reports that no builder can produce.
 *
 * `cascadeSweep` pairs any two rules that share a class and do not exclude each
 * other in their own selectors. It cannot read the builders, so a pairing the
 * DOM never makes can still come back measured; each such pairing is named here
 * by BOTH rules, so it silences that one combination and nothing else about
 * either rule. Same terms as `EXEMPT`: capped, and every row argues itself.
 */
const IMPOSSIBLE = []

/**
 * Rules whose pair is real but whose ground this cannot resolve statically.
 *
 * Deliberately tiny, and the cap below is what keeps it that way.
 */
const UNRESOLVABLE_CAP = 2

const THEMES = [
  ["dark", ':root,\n[data-dezzi][data-de-theme="dark"]'],
  ["light", ':root[data-de-theme="light"]'],
]

console.log("The contrast sweep")

/*
 * Once per accent color as well. A chosen accent replaces the accent roles
 * (`accentCss` in tokens.ts) and nothing else, so its palette is the theme
 * block with those roles overridden by the literals `accentDeclarations`
 * resolves them to, plus `--de-ac-mark`; `accent-cases` holds the CSS to the
 * same literals.
 */
const accentPalette = (selector, theme, accent) => {
  const palette = themeBlock(shellCss, selector)
  for (const line of accentDeclarations(accent, theme).split("\n").filter(Boolean)) {
    const at = line.indexOf(":")
    palette.set(line.slice(0, at).trim(), line.slice(at + 1).trim().replace(/;$/, ""))
  }
  // The one primitive a rule reads directly: a light accent's ink on white paper.
  if (ACCENT_SETS[accent][theme].mark) palette.set("--de-ac-mark", ACCENT_SETS[accent][theme].mark)
  return palette
}
const ACCENTED = THEMES.flatMap(([theme, selector]) =>
  ACCENT_COLORS.filter(({ id }) => id !== DEFAULT_ACCENT).map(({ id }) => [theme, selector, id])
)

const swept = THEMES.map(([theme, selector]) => {
  const palette = themeBlock(shellCss, selector)
  return { theme, ...sweep(shellCss, { theme, palette, glyphOnly: GLYPH_ONLY }) }
})
const sweptAccents = ACCENTED.map(([theme, selector, accent]) => {
  const palette = accentPalette(selector, theme, accent)
  return { theme: `${theme} ${accent}`, ...sweep(shellCss, { theme, palette, glyphOnly: GLYPH_ONLY }) }
})

for (const { theme, results } of [...swept, ...sweptAccents]) {
  check(`every ${theme} surface that sets its own ink and fill can be read`, () => {
    const under = results
      .filter((row) => row.measured < row.floor)
      .filter((row) => !EXEMPT.some((exempt) => exempt.probe.test(row.selector)))
      .sort((a, b) => a.measured - b.measured)
      .map((row) => `      ${row.measured}:1 (owes ${row.floor}) ${row.selector}\n        ${row.ink} on ${row.fill}`)
    assert.equal(
      under.length,
      0,
      `${under.length} ${theme} pair(s) under their floor:\n${under.join("\n")}`
    )
  })
}

/*
 * The pairs no single rule writes.
 *
 * Everything above reads one rule at a time, so it cannot see a state override
 * that sets only the plate and keeps an ink some OTHER rule won. That is how
 * the toolbar's open-panel toggles went white-on-white under the pointer in the
 * light theme: the accent hover rule set `onAccent`, the toggles' own hover
 * rule reset the plate to the neutral hover and said nothing about ink, and in
 * the dark theme white and `text` are the same to the eye — so every review
 * done in the default theme passed it. The armed row in the app menu was the
 * mirror image — its danger rule set both halves, and the generic row hover
 * out-ranked it for the plate alone.
 *
 * `cascadeSweep` resolves those: every rule's own state and every compatible
 * pair of states, with the fill and the ink each won as the browser orders
 * the rules.
 */
const cascaded = THEMES.map(([theme, selector]) => {
  const palette = themeBlock(shellCss, selector)
  return { theme, ...cascadeSweep(shellCss, { theme, palette, glyphOnly: GLYPH_ONLY }) }
})
const cascadedAccents = ACCENTED.map(([theme, selector, accent]) => {
  const palette = accentPalette(selector, theme, accent)
  return { theme: `${theme} ${accent}`, ...cascadeSweep(shellCss, { theme, palette, glyphOnly: GLYPH_ONLY }) }
})
const impossible = (row) => IMPOSSIBLE.some((entry) => entry.fill.test(row.selector) && entry.ink.test(row.inkFrom))

for (const { theme, results } of [...cascaded, ...cascadedAccents]) {
  check(`every ${theme} state that keeps another rule's ink can still be read`, () => {
    const under = results
      .filter((row) => row.measured < row.floor)
      .filter((row) => !EXEMPT.some((exempt) => exempt.probe.test(row.selector)))
      .filter((row) => !impossible(row))
      .sort((a, b) => a.measured - b.measured)
      .map(
        (row) =>
          `      ${row.measured}:1 (owes ${row.floor}) ${row.selector}\n` +
          `        ink ${row.ink} (won by ${row.inkFrom}) on ${row.fill}`
      )
    assert.equal(
      under.length,
      0,
      `${under.length} ${theme} cascaded pair(s) under their floor — a rule sets the plate and leaves the ink to another:\n${under.join("\n")}`
    )
  })
}

check("the cascaded sweep is reading the real stylesheet, including the state that motivated it", () => {
  const TOGGLE_HOVER = '.de-toolbar .de-tool--quiet[aria-pressed="true"]:hover'
  for (const { theme, results, unresolvable } of cascaded) {
    assert.ok(results.length >= 30, `only ${results.length} ${theme} cascaded pairs — the resolver stopped seeing the sheet`)
    assert.ok(
      unresolvable.length <= UNRESOLVABLE_CAP,
      `${unresolvable.length} ${theme} cascaded pair(s) cannot be resolved, over the cap of ${UNRESOLVABLE_CAP}`
    )
    // A pressed panel toggle under the pointer, which now states both halves
    // and so is measured by the one-rule sweep. If a refactor drops its ink
    // again, it has to reappear here instead — asserted by name so neither
    // sweep can go green by losing sight of it.
    const measured =
      results.some((row) => row.selector === TOGGLE_HOVER) ||
      swept.find((row) => row.theme === theme).results.some((row) => row.selector === TOGGLE_HOVER)
    assert.ok(measured, `${theme}: the pressed panel toggle's hover is measured by neither sweep`)
  }
})

/*
 * The inside of a filled row, which neither sweep can see.
 *
 * A token row takes the accent fill and `onAccent` when it is the binding, and
 * its parts inherit that ink — unless a part declares its own, which beats an
 * inherited value at any specificity. The glyph preview did: `text` on the
 * indigo, 2.85:1 in light and a passing 4.76:1 in dark, so the chosen icon in
 * the icon picker failed only in the theme nobody reviewed it in. Nothing in
 * the selector says the swatch sits in the row, so no cascade read of the sheet
 * can pair them; this pins the rule instead.
 *
 * Read off the sheet rather than listed, so a part that gains a colour next
 * month is held to it the day it does.
 */
check("every token-row part with its own ink is re-inked on the selected row", () => {
  const css = shellCss.replace(/\/\*[\s\S]*?\*\//g, "")
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selectors: selector.split(",").map((s) => s.replace(/\s+/g, " ").trim()),
    body,
  }))
  const inked = rules
    .filter(({ body }) => /(^|[;\s])color\s*:/.test(body))
    .flatMap(({ selectors }) => selectors)
    .filter((s) => /^\.de-token-(row-[\w-]+|swatch[\w-]*)$/.test(s))
  assert.ok(inked.includes(".de-token-swatch--glyph"), "the glyph preview no longer declares an ink — re-read this case")
  for (const part of inked) {
    const restated = rules.some(
      ({ selectors, body }) =>
        selectors.includes(`.de-token-row[aria-selected="true"] ${part}`) &&
        /(^|[;\s])color\s*:\s*var\(--de-color-on-accent\b/.test(body)
    )
    assert.ok(restated, `${part} declares its own ink and keeps it on the selected row's indigo`)
  }
})

/*
 * The sweep has to be MEASURING something, and this is the case that says so.
 *
 * A resolver that silently returned null for everything would report zero
 * failures and pass the two cases above for ever. The count is the evidence
 * that they mean anything, and it is asserted as a floor rather than an exact
 * number so that adding a rule does not fail an unrelated test.
 */
/*
 * The send states on a Changes row set only their ink: the ground is the row's
 * card, which the sweep above cannot pair them with. So they are measured here
 * by hand, on the card at rest and under the pointer, and the finished row's
 * quieter sentence is measured against the open row's, not only against the
 * card: "quieter" must still be readable, and must actually be quieter.
 */
check("every send state on a Changes row reads on its card, and a finished row reads quieter than an open one", () => {
  const ruleInk = (selector) => {
    // At the start of a line, so `.de-ann-item-line` is not found inside a
    // longer selector that ends with it.
    const found = shellCss.indexOf(`\n${selector} {`)
    assert.ok(found !== -1, `no rule for ${selector}`)
    const at = found + 1
    const body = shellCss.slice(at, shellCss.indexOf("}", at))
    const color = /(?:^|[;{\s])color:\s*([^;]+);/.exec(body)
    assert.ok(color, `${selector} sets no ink`)
    return color[1].trim()
  }
  const inks = {
    word: ruleInk(".de-ann-state"),
    done: ruleInk('.de-ann-state[data-de-state="done"]'),
    adapted: ruleInk('.de-ann-state[data-de-state="adapted"]'),
    danger: ruleInk('.de-ann-state[data-de-state="missing"],\n.de-ann-state[data-de-state="rejected"]'),
    // An unsent edit on a shared component ("Used in 5 places").
    shared: ruleInk('.de-ann-state[data-de-state="shared"]'),
    detail: ruleInk(".de-ann-state-detail"),
    finished: ruleInk('.de-ann-item[data-de-state="done"] .de-ann-item-line'),
    open: ruleInk(".de-ann-item-line"),
  }
  for (const [theme, selector] of THEMES) {
    const palette = themeBlock(shellCss, selector)
    const panel = parseColor("var(--de-color-bg)", palette)
    const solid = (value) => over(parseColor(value, palette), panel)
    for (const ground of ["var(--de-color-bg-raised)", "var(--de-color-bg-raised-hover)"]) {
      const card = solid(ground)
      for (const [name, ink] of Object.entries(inks)) {
        const measured = ratio(over(parseColor(ink, palette), card), card)
        assert.ok(measured >= 4.5, `${theme}: the ${name} ink is ${measured}:1 on ${ground}`)
      }
      const quiet = ratio(over(parseColor(inks.finished, palette), card), card)
      const loud = ratio(over(parseColor(inks.open, palette), card), card)
      assert.ok(quiet < loud, `${theme}: a finished row's sentence (${quiet}:1) does not read quieter than an open one (${loud}:1)`)
    }
  }
})

/*
 * Roadmap O9. The busy band (the Working word, the Audit button, the run
 * card's state) was the panel's outer edge at ink 26%, and in light it passed
 * under a quiet word as a grey block, not as motion. And in dark the Adapted
 * word (75% white) and its fact (70%) were one grey. Both measured on the row
 * card, at rest and hovered.
 */
check("the Working band stays a light pass, and Adapted reads apart from its fact in both themes", () => {
  const ruleBody = (selector) => {
    const found = shellCss.indexOf(`\n${selector}`)
    assert.ok(found !== -1, `no rule for ${selector}`)
    return shellCss.slice(found + 1, shellCss.indexOf("}", found + 1))
  }
  const ink = (selector) => {
    const color = /(?:^|[;{\s])color:\s*([^;]+);/.exec(ruleBody(selector))
    assert.ok(color, `${selector} sets no ink`)
    return color[1].trim()
  }
  const gradient = /linear-gradient\(90deg,\s*transparent,\s*(.+),\s*transparent\)/.exec(ruleBody(".de-button[data-de-busy]::after,"))
  assert.ok(gradient, "the busy band is no longer a three-stop sweep: re-read this case")
  const word = ink(".de-ann-state {")
  const adapted = ink('.de-ann-state[data-de-state="adapted"] {')
  const fact = ink('.de-ann-state[data-de-state="adapted"] + .de-ann-state-detail {')
  for (const [theme, selector] of THEMES) {
    const palette = themeBlock(shellCss, selector)
    const panel = parseColor("var(--de-color-bg)", palette)
    for (const ground of ["var(--de-color-bg-raised)", "var(--de-color-bg-raised-hover)"]) {
      const card = over(parseColor(ground, palette), panel)
      // The band is the surface's own ink at a share; on a row it is the word's.
      const peak = parseColor(gradient[1].replace(/currentColor/g, word), palette)
      assert.ok(peak, `${theme}: the band's peak did not resolve (${gradient[1]})`)
      const band = ratio(over(peak, card), card)
      assert.ok(band < 1.4, `${theme}: the Working band peaks at ${band}:1 on ${ground}, a block rather than a pass`)
      assert.ok(band > 1.05, `${theme}: the Working band is ${band}:1 on ${ground}, too faint to read as motion`)
      const loud = ratio(over(parseColor(adapted, palette), card), card)
      const quiet = ratio(over(parseColor(fact, palette), card), card)
      assert.ok(quiet >= 4.5, `${theme}: Adapted's fact is ${quiet}:1 on ${ground}`)
      assert.ok(loud - quiet >= 1.5, `${theme}: Adapted (${loud}:1) and its fact (${quiet}:1) are one grey on ${ground}`)
    }
  }
})

/*
 * The pin's three looks (roadmap wave 3, K1) sit over the app, not over a
 * surface this sheet paints, so they are measured against a white page and a
 * near-black one. The finished pin is one full look against the open one: its
 * check reads on it, its edge reads on both pages, it is never much louder in
 * lightness than the open pin of either theme, and it carries no hue, which
 * is where its quiet comes from. Finished is measured against open, not only
 * against the page.
 */
check("a finished pin reads on a light and a dark page, and reads quieter than an open one in both themes", () => {
  const rule = (selector) => {
    const at = shellCss.indexOf(`\n${selector} {`)
    assert.ok(at !== -1, `no rule for ${selector}`)
    return shellCss.slice(at + 1, shellCss.indexOf("}", at + 1))
  }
  const value = (body, property) => {
    const found = new RegExp(`(?:^|[;{\\s])${property}:\\s*([^;]+);`).exec(body)
    assert.ok(found, `no ${property}`)
    return found[1].trim()
  }
  const open = value(rule(".de-ann-marker"), "background")
  const finishedBody = rule('.de-ann-marker[data-de-pin="finished"]')
  const finished = value(finishedBody, "background")
  const glyph = value(finishedBody, "color")
  const pages = { white: { r: 255, g: 255, b: 255, a: 1 }, dark: { r: 23, g: 23, b: 23, a: 1 } }
  const chroma = (c) => Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b)
  for (const [theme, selector] of THEMES) {
    const palette = themeBlock(shellCss, selector)
    const quiet = parseColor(finished, palette)
    const loud = parseColor(open, palette)
    assert.ok(quiet && loud, `${theme}: a pin fill did not resolve`)
    assert.ok(ratio(parseColor(glyph, palette), quiet) >= 4.5, `${theme}: the check is ${ratio(parseColor(glyph, palette), quiet)}:1 on the finished pin`)
    for (const [name, page] of Object.entries(pages)) {
      const edge = ratio(quiet, page)
      assert.ok(edge >= 3, `${theme}: a finished pin is ${edge}:1 on a ${name} page`)
      const openEdge = ratio(loud, page)
      assert.ok(edge <= openEdge * 1.2, `${theme}: a finished pin (${edge}:1) is louder than an open one (${openEdge}:1) on a ${name} page`)
    }
    assert.ok(chroma(quiet) < 12 && chroma(loud) > 120, `${theme}: the finished pin keeps a hue (${chroma(quiet)}) or the open one lost it (${chroma(loud)})`)
  }
})

/*
 * The run session section: a flush panel section (`background: transparent` on
 * the panel ground), its status dot, metadata subtitle, inline recovery bar
 * and fix buttons, grouped sent list, prominent Open chat link, Agent section
 * inline errors, and the log well. Many of these inherit their ground, so the
 * single-rule sweep above cannot pair them on its own.
 */
check("every run-session and inline-error selector reads at WCAG AA (>= 4.5:1) in both themes", () => {
  const ruleBody = (selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(shellCss)
    assert.ok(match, `no rule for ${selector}`)
    return match[1]
  }
  const ruleProp = (selector, prop) => {
    const found = new RegExp(`(?:^|[;{\\s])${prop}:\\s*([^;]+);`).exec(ruleBody(selector))
    assert.ok(found, `${selector} sets no ${prop}`)
    return found[1].trim()
  }
  const ruleInk = (selector) => ruleProp(selector, "color")

  // `.de-run`, `.de-run-recovery`, `.de-run-sent--link-only`, and `.de-run-fix` sit flush on the panel ground;
  // `.de-run-sent` holds sent annotations in a recessed `field` container with transparent rows inside.
  assert.equal(ruleProp(".de-run", "background"), "transparent", ".de-run should sit flush on the panel ground")
  assert.doesNotMatch(ruleBody(".de-run-recovery"), /(?:^|[;\s])background\s*:/, ".de-run-recovery paints its own ground")
  assert.match(ruleProp(".de-run-sent", "background"), /^var\(--de-color-field\b/, ".de-run-sent should paint the recessed field container")
  assert.equal(ruleProp(".de-run-sent--link-only", "background"), "transparent", ".de-run-sent--link-only should sit flush on the panel ground")
  assert.equal(ruleProp(".de-run-sent-list", "background"), "transparent", ".de-run-sent-list should inherit .de-run-sent's ground")
  assert.equal(ruleProp(".de-run-sent-row", "background"), "transparent", ".de-run-sent-row should inherit .de-run-sent's ground")
  assert.equal(ruleProp(".de-run-fix", "background"), "transparent", "secondary .de-run-fix should sit flush on the panel ground")

  const onPanel = {
    word: ruleInk(".de-run-dot,\n.de-run-state"),
    done: ruleInk('.de-run[data-de-run-state="done"] .de-run-state'),
    asking: ruleInk('.de-run[data-de-run-state="permission"] .de-run-state,\n.de-run[data-de-run-state="asking"] .de-run-state'),
    time: ruleInk(".de-run-time"),
    meta: ruleInk(".de-run-meta"),
    line: ruleInk(".de-run-line"),
    danger: ruleInk(".de-run-line--danger"),
    fix: ruleInk(".de-run-fix"),
    fixDisabled: ruleInk(".de-run-fix[disabled]"),
    sessionLink: ruleInk(".de-run-session-link"),
    mcpError: ruleInk(".de-mcp-error"),
  }
  const indicators = {
    base: ruleProp(".de-run-indicator", "background"),
    live: ruleProp(
      '.de-run[data-de-run-state="queued"] .de-run-indicator,\n.de-run[data-de-run-state="starting"] .de-run-indicator,\n.de-run[data-de-run-state="working"] .de-run-indicator',
      "background"
    ),
    done: ruleProp('.de-run[data-de-run-state="done"] .de-run-indicator', "background"),
    failed: ruleProp(
      '.de-run[data-de-run-state="failed"] .de-run-indicator,\n.de-run[data-de-run-state="needs-sign-in"] .de-run-indicator',
      "background"
    ),
    asking: ruleProp(
      '.de-run[data-de-run-state="permission"] .de-run-indicator,\n.de-run[data-de-run-state="asking"] .de-run-indicator',
      "background"
    ),
    stopped: ruleProp(
      '.de-run[data-de-run-state="stopped"] .de-run-indicator,\n.de-run[data-de-run-state="undone"] .de-run-indicator',
      "background"
    ),
  }
  const inWell = {
    armed: ruleInk(".de-run .de-run-btn.de-run-undo--armed"),
    sentHead: ruleInk(".de-run-sent-head"),
    sentRow: ruleInk(".de-run-sent-row"),
    sessionLink: ruleInk(".de-run-session-link"),
    step: ruleInk(".de-run-step-title"),
    failed: ruleInk('.de-run-step[data-de-status="failed"] .de-run-step-mark'),
    words: ruleInk(".de-run-words"),
    empty: ruleInk(".de-run-log-empty"),
    where: ruleInk(".de-run-where"),
    place: ruleInk(".de-run-proof-dir,\n.de-run-proof-file"),
    value: ruleInk(".de-run-proof-change"),
    more: ruleInk(".de-run-proof-more"),
  }
  const fixHoverInk = ruleInk(".de-run-fix:not([disabled]):not(.de-run-fix--primary):hover")
  const fixHoverBg = ruleProp(".de-run-fix:not([disabled]):not(.de-run-fix--primary):hover", "background")
  const primaryFixInk = ruleInk(".de-run-fix--primary")
  const primaryFixBg = ruleProp(".de-run-fix--primary", "background")
  const primaryFixHoverInk = ruleInk(".de-run-fix--primary:not([disabled]):hover")
  const primaryFixHoverBg = ruleProp(".de-run-fix--primary:not([disabled]):hover", "background")

  for (const [theme, selector] of THEMES) {
    const palette = themeBlock(shellCss, selector)
    const panel = parseColor("var(--de-color-bg)", palette)
    const solid = (value, under = panel) => over(parseColor(value, palette), under)
    for (const [name, ink] of Object.entries(onPanel)) {
      const measured = ratio(over(parseColor(ink, palette), panel), panel)
      assert.ok(measured >= 4.5, `${theme}: the run section's ${name} ink is ${measured}:1 on panel bg`)
    }
    for (const [state, fill] of Object.entries(indicators)) {
      const measured = ratio(solid(fill, panel), panel)
      assert.ok(measured >= 4.5, `${theme}: .de-run-indicator (${state}) is ${measured}:1 on panel bg`)
    }
    const well = solid("var(--de-color-field)", panel)
    for (const [name, ink] of Object.entries(inWell)) {
      const measured = ratio(over(parseColor(ink, palette), well), well)
      assert.ok(measured >= 4.5, `${theme}: ${name} ink is ${measured}:1 in the field well`)
    }
    const hoverWell = solid(fixHoverBg, panel)
    assert.ok(
      ratio(over(parseColor(fixHoverInk, palette), hoverWell), hoverWell) >= 4.5,
      `${theme}: .de-run-fix:hover is under 4.5:1`
    )
    const primaryBg = solid(primaryFixBg, panel)
    assert.ok(
      ratio(over(parseColor(primaryFixInk, palette), primaryBg), primaryBg) >= 4.5,
      `${theme}: .de-run-fix--primary is under 4.5:1`
    )
    const primaryHoverBg = solid(primaryFixHoverBg, panel)
    assert.ok(
      ratio(over(parseColor(primaryFixHoverInk, palette), primaryHoverBg), primaryHoverBg) >= 4.5,
      `${theme}: .de-run-fix--primary:hover is under 4.5:1`
    )
  }

  // Accent-driven link and live indicator hold >= 4.5:1 across every accent in both themes
  // (on both panel ground for link-only mode and the field well inside .de-run-sent).
  for (const [theme, selector, accent] of ACCENTED) {
    const palette = accentPalette(selector, theme, accent)
    const panel = parseColor("var(--de-color-bg)", palette)
    const well = over(parseColor("var(--de-color-field)", palette), panel)
    const linkRatio = ratio(over(parseColor(onPanel.sessionLink, palette), panel), panel)
    assert.ok(linkRatio >= 4.5, `${theme} ${accent}: .de-run-session-link is ${linkRatio}:1 on panel bg`)
    const linkWellRatio = ratio(over(parseColor(inWell.sessionLink, palette), well), well)
    assert.ok(linkWellRatio >= 4.5, `${theme} ${accent}: .de-run-session-link is ${linkWellRatio}:1 in .de-run-sent well`)
    const dotRatio = ratio(over(parseColor(indicators.live, palette), panel), panel)
    assert.ok(dotRatio >= 4.5, `${theme} ${accent}: .de-run-indicator (live) is ${dotRatio}:1 on panel bg`)
  }
})

/*
 * A typed-in value equal to one token reads in `lintWarning` inside the field
 * well: a token field's name, a number field's digits. The rule inherits its
 * ground, so `KNOWN_GROUNDS` names the well, and the hovered well is measured
 * here because a pointer over the field is the moment someone reads it.
 */
check("the matches ink reads in the field well, at rest and hovered, in both themes", () => {
  const MATCH = /^\.de-token-field-name--match\b/
  for (const { theme, results } of swept) {
    const row = results.find((entry) => MATCH.test(entry.selector))
    assert.ok(row, `${theme}: the sweep does not measure the matches ink`)
    assert.equal(row.groundedBy, "--de-color-field", `${theme}: the matches ink is measured on ${row.groundedBy}`)
    assert.match(row.ink, /--de-color-lint-warning/, `${theme}: the matches ink is ${row.ink}, not the lint-warning role`)
    // The token field's hexagon beside that ink is measured in the same well.
    const glyph = results.find((entry) => /^\.de-token-field-glyph\b/.test(entry.selector))
    assert.ok(glyph, `${theme}: the sweep does not measure the matches hexagon`)
    assert.equal(glyph.groundedBy, "--de-color-field", `${theme}: the matches hexagon is measured on ${glyph.groundedBy}`)
  }
  for (const [theme, selector] of THEMES) {
    const palette = themeBlock(shellCss, selector)
    const panel = parseColor("var(--de-color-bg)", palette)
    const ink = parseColor("var(--de-color-lint-warning)", palette)
    for (const well of ["--de-color-field", "--de-color-field-hover"]) {
      const ground = over(parseColor(`var(${well})`, palette), panel)
      const measured = ratio(over(ink, ground), ground)
      assert.ok(measured >= 4.5, `${theme}: lint-warning is ${measured}:1 on ${well}`)
    }
  }
})

check("the color grid's keyboard cursor, an accent rule on the raised hover, is a mark that reads in both themes", () => {
  // Read from the stylesheet: the grid cells take the list row's cursor, and no grid rule repaints it.
  const cursor = /\.de-token-row\[data-active="true"\]\s*\{([^}]*)\}/.exec(shellCss)?.[1] ?? ""
  const wash = /background:\s*([^;]+);/.exec(cursor)?.[1]
  const rule = /box-shadow:\s*inset 0 0 0 1px ([^;]+);/.exec(cursor)?.[1]
  assert.ok(wash && rule, "the token row's keyboard cursor rule is gone")
  const grid = [...shellCss.matchAll(/([^{}]*data-de-view="grid"[^{}]*)\{([^}]*)\}/g)]
  assert.ok(grid.length, "the stylesheet has no grid view")
  for (const [, selector, body] of grid) assert.doesNotMatch(body, /background|box-shadow/, `${selector.trim()} repaints the cursor`)
  for (const [theme, selector] of THEMES) {
    const palette = themeBlock(shellCss, selector)
    const card = over(parseColor("var(--de-color-bg-raised)", palette), parseColor("var(--de-color-bg)", palette))
    const ground = over(parseColor(wash.trim(), palette), card)
    const measured = ratio(over(parseColor(rule.trim(), palette), ground), ground)
    assert.ok(measured >= 3, `${theme}: the grid cursor is ${measured}:1 on its cell`)
  }
})

check("the sweep is reading the real stylesheet, not an empty one", () => {
  for (const { theme, results } of swept) {
    assert.ok(
      results.length >= 50,
      `only ${results.length} ${theme} pairs resolved — the sweep has stopped seeing the sheet`
    )
  }
})

check("nothing has quietly dropped out of the sweep's reach", () => {
  for (const { theme, unresolvable } of swept) {
    const named = unresolvable.map((row) => `      ${row.selector} — ${row.ink} on ${row.fill}`)
    assert.ok(
      unresolvable.length <= UNRESOLVABLE_CAP,
      `${unresolvable.length} ${theme} pair(s) cannot be resolved, over the cap of ${UNRESOLVABLE_CAP}:\n${named.join("\n")}\n` +
        "      Either teach `tools/contrast.mjs` the value, or raise the cap with a reason."
    )
  }
})

/*
 * The exemption list is a liability, so it is bounded too.
 *
 * Every entry is a promise that a surface holds no text. The cheapest way for
 * this suite to stop meaning anything is for that list to grow one plausible
 * row at a time until the 4.5 floor applies to nothing.
 */
check("the exemptions are still few, and every one still matches something", () => {
  assert.ok(GLYPH_ONLY.length <= 4, `${GLYPH_ONLY.length} glyph families — the 4.5 floor is eroding`)
  assert.ok(EXEMPT.length <= 2, `${EXEMPT.length} outright exemptions — each one is an unmeasured surface`)
  const selectors = swept[0].results.map((row) => row.selector)
  for (const probe of [...GLYPH_ONLY, ...EXEMPT.map((e) => e.probe)]) {
    assert.ok(
      selectors.some((selector) => probe.test(selector)),
      `${probe} exempts nothing — the rule was renamed or deleted, so the exemption is stale`
    )
  }
  // An exemption with no argument is a suppressed test. This is the only thing
  // stopping the list above from becoming one.
  for (const { probe, why } of EXEMPT) {
    assert.ok(why && why.length > 80, `${probe} is exempt without saying why`)
  }
  // The same terms for combinations declared impossible: few, argued, and each
  // still naming a pairing the sweep actually produces.
  assert.ok(IMPOSSIBLE.length <= 2, `${IMPOSSIBLE.length} impossible combinations — each one is an unmeasured state`)
  for (const entry of IMPOSSIBLE) {
    assert.ok(entry.why && entry.why.length > 80, `${entry.fill} + ${entry.ink} is excused without saying why`)
    assert.ok(
      cascaded.some(({ results }) => results.some(impossible)),
      `${entry.fill} + ${entry.ink} excuses nothing — the pairing is gone, so the entry is stale`
    )
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
