# Design options for DesignLayer

Use this when the user asks you to add design options or controls to a page.
DesignLayer's **Design options** tab then lists them, and the designer changes
them on the live page.

The app never imports DesignLayer. Write one file in the app, for example
`src/designlayer-options.ts`. It publishes a store on
`window.__DESIGNLAYER_CONTROLS__` only in development, behind
`import.meta.env.DEV` (Vite) or `process.env.NODE_ENV !== "production"`. In
production nothing is published and every option keeps its default. To remove
it, delete the file and the lines that read it.

## The store

- `getData()`: an object from path to input. A dot in the path makes a folder:
  `"Card glow.blur"` is `blur` in the folder `Card glow`.
- `getVisiblePaths()`: the paths to list, in order.
- `setValueAtPath(path, value, fromPanel)`: DesignLayer calls it when the
  designer changes a value. Save the value, then call every listener.
- `useStore: { subscribe(listener) }` (optional): returns a function that
  removes the listener. Without it, DesignLayer still reads again every second.
- `scope: "app"` (optional): options for every page. They list after the page's own.

`window.__DESIGNLAYER_CONTROLS__` holds one store or an array of stores. When
an array is there, add yours to it.

## An input

`{ type, value, label, settings, disabled }`. `label` replaces the last part
of the path. `disabled: true` shows the value and blocks changes.

- `BOOLEAN`: a switch. `value` is `true` or `false`.
- `NUMBER`: a number field. With `settings: { min, max, step }` it also gets a slider.
- `COLOR`: a text field. A hex string such as `"#6366f1"` also gets a color picker.
- `STRING`: a text field.
- Any type with `settings: { keys, values }` (two arrays of the same length)
  is a choice: `keys` are the labels the designer sees, `values` what is saved.

Any other type shows its value as text and cannot be changed.

## Example (React)

Keep the defaults in one exported object literal, one object per folder, so
Apply to code, or your agent, can change a default. Give each file its own `id`.

```ts
import { useSyncExternalStore } from "react"

export const DESIGN_DEFAULTS = {
  "Card glow": { on: true, blur: 12, color: "#6366f1" },
  Card: { density: "comfortable" },
}
type Defaults = typeof DESIGN_DEFAULTS
const values: Record<string, unknown> = Object.fromEntries(Object.entries(DESIGN_DEFAULTS)
  .flatMap(([folder, keys]) => Object.entries(keys).map(([key, value]) => [`${folder}.${key}`, value])))
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

const store = {
  id: "card-options",
  getData: () => ({
    "Card glow.on": { type: "BOOLEAN", value: values["Card glow.on"] },
    "Card glow.blur": { type: "NUMBER", value: values["Card glow.blur"], settings: { min: 0, max: 40, step: 1 } },
    "Card glow.color": { type: "COLOR", value: values["Card glow.color"] },
    "Card.density": { type: "STRING", value: values["Card.density"], settings: { keys: ["Compact", "Comfortable"], values: ["compact", "comfortable"] } },
  }),
  getVisiblePaths: () => Object.keys(values),
  setValueAtPath: (path: string, value: unknown) => { values[path] = value; listeners.forEach((listener) => listener()) },
  useStore: { subscribe },
}

if (import.meta.env.DEV) {
  const win = window as { __DESIGNLAYER_CONTROLS__?: unknown }
  const old = win.__DESIGNLAYER_CONTROLS__
  const others = (Array.isArray(old) ? old : old ? [old] : []) as { id?: string }[]
  win.__DESIGNLAYER_CONTROLS__ = [...others.filter((other) => other.id !== store.id), store]
}

export function useDesignOption<F extends keyof Defaults, K extends keyof Defaults[F]>(folder: F, key: K) {
  const path = `${folder}.${String(key)}`
  return useSyncExternalStore(subscribe, () => values[path], () => DESIGN_DEFAULTS[folder][key]) as Defaults[F][K]
}
```

DesignLayer ignores `id`. It lets a hot reload replace the old store rather
than list it twice. In Next.js, put `"use client"` first and write
`process.env.NODE_ENV !== "production" && typeof window !== "undefined"` in
place of `import.meta.env.DEV`.

A component reads an option with `useDesignOption("Card glow", "blur")`. When the
designer likes a value, they send a note, and you write that value into
`DESIGN_DEFAULTS`.
