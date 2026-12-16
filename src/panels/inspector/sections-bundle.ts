/**
 * Selection-only inspector sections, grouped as one lazy ESM chunk
 * (`dist/chunks/inspector-sections.js`) so cold boot with no selection never
 * parses the 14 section builders or their stylesheets until first input or
 * selection.
 */

import { ensureSheet } from "../../core/css-slots"
import { optionsCss } from "../../core/css/options"
import { tokenPickerCss } from "../../core/css/token-picker"
import { variantsCss } from "../../core/css/variants"
import type { InspectorSection } from "./index"

import { closeLayerHeaderMenus, layerHeaderSection } from "./section-layer-header"
import { iconSection } from "./section-icon"
import { instanceSection } from "./section-instance"
import { positionSection, resetRotationShown } from "./section-position"
import { installAutoLayoutCommands, unifiedLayoutSection } from "./section-unified-layout"
import { responsiveSection } from "./section-responsive"
import { appearanceSection } from "./section-appearance"
import { fillSection } from "./section-fill"
import { strokeSection } from "./section-stroke"
import { effectsSection } from "./section-effects"
import { selectionColorsSection } from "./section-selection-colors"
import { typographySection } from "./section-typography"
import { classesSection } from "./section-classes"
import { closeTokenPicker } from "./token-picker"

/** Figma's own top-to-bottom order, minus the sections with no DOM analogue. */
export const SECTIONS: InspectorSection[] = [
  layerHeaderSection,
  iconSection,
  instanceSection,
  positionSection,
  unifiedLayoutSection,
  appearanceSection,
  typographySection,
  fillSection,
  strokeSection,
  effectsSection,
  selectionColorsSection,
  responsiveSection,
  classesSection,
]

export const SOURCE_SECTIONS: InspectorSection[] = [instanceSection, classesSection]

export const PRIMARY_ONLY = new Set<InspectorSection>([
  iconSection,
  instanceSection,
  responsiveSection,
  classesSection,
])

/** Ensures the lazy CSS sheets used by selection sections are mounted in cascade order. */
export function ensureSectionSheets(): void {
  ensureSheet("options", optionsCss)
  ensureSheet("token-picker", tokenPickerCss)
  ensureSheet("variants", variantsCss)
}

export { closeLayerHeaderMenus, resetRotationShown, installAutoLayoutCommands, closeTokenPicker }
