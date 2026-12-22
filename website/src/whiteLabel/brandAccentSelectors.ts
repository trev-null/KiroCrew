import type { BrandAccentMode } from './brandAccentCore'

/**
 * Where the brand accent paints, per mode: the page's root, except under the
 * high-contrast themes, which keep their own accent.
 */
const notHighContrast = ':not([data-theme^="highcontrast-"])'

export const brandAccentSelector: Record<BrandAccentMode, string> = {
  dark: `html:not([data-mode="light"])${notHighContrast}`,
  light: `html[data-mode="light"]${notHighContrast}`,
}
