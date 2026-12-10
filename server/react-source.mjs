/**
 * Every JSX element a React source file writes, by tag name and line.
 *
 * `server/component-usage.mjs` counts where a component is used from this.
 * This module used to be the React source writer too (deleting and inserting
 * JSX elements by byte-range splice); that went when edits became notes for a
 * coding agent, and the walk is what is left. `jsxSiblings` answers the engine
 * socket's `getSiblings` (runtime/launcher.mjs), so jscodeshift never loads.
 */

/** `div`, `Foo.Bar`, `svg:rect` — whatever the JSX actually says. */
export function jsxName(name) {
  if (!name) return ""
  if (name.type === "JSXIdentifier") return name.name
  if (name.type === "JSXMemberExpression") return `${jsxName(name.object)}.${jsxName(name.property)}`
  if (name.type === "JSXNamespacedName") return `${jsxName(name.namespace)}:${jsxName(name.name)}`
  return ""
}

/**
 * Every JSX element in the file, in source order, with its tag and line.
 *
 * A hand-rolled walk rather than `@babel/traverse`, which this package does not
 * depend on and would have to. The walk is generic — it recurses into any node
 * or array it finds — so it reaches JSX wherever it is written: inside a
 * ternary, a callback, a default parameter, a decorator.
 */
export function scanJsx(ast) {
  const nodes = []

  const visit = (node) => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child)
      return
    }
    if (!node || typeof node !== "object" || typeof node.type !== "string") return

    if (node.type === "JSXElement") {
      nodes.push({ tagName: jsxName(node.openingElement.name), line: node.loc?.start?.line ?? 0 })
      // Attributes can hold whole trees — `icon={<Star />}` — and those count
      // as usages too.
      visit(node.openingElement.attributes)
      visit(node.children)
      return
    }

    for (const key of Object.keys(node)) {
      if (key === "loc" || key === "leadingComments" || key === "trailingComments") continue
      visit(node[key])
    }
  }

  visit(ast.program ?? ast)
  return nodes
}

/** The vendor's naming for a sibling row: one level of `Foo.Bar`, else "Unknown". */
function siblingName(name, members) {
  if (name.type === "JSXIdentifier") return name.name
  if (members && name.type === "JSXMemberExpression") return `${name.object.name}.${name.property.name}`
  return "Unknown"
}

/**
 * The children of the JSX element (or fragment) that opens on `parentLine`, as
 * the layers tree and Arrange ask for them: `{ componentName, lineNumber }`
 * per child element, in order. `null` when nothing opens on that line.
 *
 * The rules are the vendor's `getSiblings` (react-rewrite-cli 0.1.1,
 * `dist/transform.js`), kept to the letter so the answer did not change when
 * it stopped going through jscodeshift: the LAST element in a pre-order walk
 * whose opening tag starts on the line wins, a fragment only when no element
 * does, and an expression child counts when it is `{a && <X />}` or
 * `{c ? <X /> : …}`, named by its inner tag and placed at the braces' line.
 * Text, spreads and every other expression are skipped. `parentLine` is
 * compared strictly, as there: a line sent as a string matches nothing.
 */
export function jsxSiblings(ast, parentLine) {
  let element = null
  let fragment = null

  const visit = (node) => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child)
      return
    }
    if (!node || typeof node !== "object" || typeof node.type !== "string") return
    if (node.type === "JSXElement" && node.openingElement?.loc?.start?.line === parentLine) element = node
    if (node.type === "JSXFragment" && node.openingFragment?.loc?.start?.line === parentLine) fragment = node
    for (const key of Object.keys(node)) {
      if (key === "loc" || key === "leadingComments" || key === "trailingComments" || key === "innerComments") continue
      visit(node[key])
    }
  }
  visit(ast.program ?? ast)

  const parent = element ?? fragment
  if (!parent) return null
  const siblings = []
  for (const child of parent.children ?? []) {
    if (child.type === "JSXElement") {
      siblings.push({
        componentName: siblingName(child.openingElement.name, true),
        lineNumber: child.openingElement.loc?.start?.line ?? 0,
      })
    } else if (child.type === "JSXExpressionContainer") {
      const expression = child.expression
      const inner =
        expression.type === "LogicalExpression" && expression.right?.type === "JSXElement"
          ? expression.right
          : expression.type === "ConditionalExpression" && expression.consequent?.type === "JSXElement"
            ? expression.consequent
            : null
      if (inner) {
        siblings.push({
          componentName: siblingName(inner.openingElement.name, false),
          lineNumber: child.loc?.start?.line ?? 0,
        })
      }
    }
  }
  return siblings
}
