/**
 * A colour swatch that opens the system colour picker: shown beside a colour's
 * text field, so a person can pick a colour or type one (the dashboard's
 * Branding).
 */
const HEX = /^#[0-9a-fA-F]{6}$/

/** The theme's own accent as `#rrggbb`, the picker's start before a colour is chosen. */
function themeAccentHex(): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
  return HEX.test(value) ? value : '#000000'
}

export function isHexColor(value: string): boolean {
  return HEX.test(value)
}

export default function ColorSwatchPicker({ value, onChange, onCommit, label, disabled = false, testId }: {
  /** The colour typed so far; anything but `#rrggbb` shows the theme's accent. */
  value: string
  onChange: (hex: string) => void
  /** Called when the picker closes, for a page that writes a field on blur. */
  onCommit?: () => void
  label: string
  disabled?: boolean
  testId?: string
}) {
  return (
    <input
      type="color"
      aria-label={label}
      value={HEX.test(value) ? value : themeAccentHex()}
      onChange={e => onChange(e.target.value)}
      onBlur={onCommit}
      disabled={disabled}
      data-testid={testId}
      className="h-9 w-11 shrink-0 cursor-pointer rounded-md border border-border bg-transparent p-0.5 disabled:cursor-not-allowed disabled:opacity-50"
    />
  )
}
