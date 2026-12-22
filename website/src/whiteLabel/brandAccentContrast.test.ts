// The brand accent core measures contrast the way lib/iconContrast does, for a
// spread of colours on the stock dark background.
import { describe, expect, it } from 'vitest'
import { contrastRatio, relativeLuminance } from '../lib/iconContrast'
import { rgbContrast } from './brandAccent'

/** A spread of colours: greys, primaries, the stock purple, and a coarse RGB grid. */
const COLOURS = [
  '#000000', '#ffffff', '#808080', '#12141a', '#fafafa', '#8e48ff', '#7c3aed',
  '#ff0000', '#00ff00', '#0000ff', '#ffd400', '#00d492', '#0055aa', '#123456', '#1a7f37', '#f5f5a0',
  ...Array.from({ length: 6 * 6 * 6 }, (_, i) => {
    const step = (n: number) => (n * 51).toString(16).padStart(2, '0')
    return `#${step(Math.floor(i / 36))}${step(Math.floor(i / 6) % 6)}${step(i % 6)}`
  }),
]

describe('the brand accent core', () => {
  it('measures contrast as lib/iconContrast does', () => {
    for (const colour of COLOURS) {
      const n = parseInt(colour.slice(1), 16)
      const rgb = [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff] as const
      const expected = contrastRatio(relativeLuminance(...rgb), relativeLuminance(0x12, 0x14, 0x1a))
      expect(rgbContrast(rgb, [0x12, 0x14, 0x1a])).toBeCloseTo(expected, 12)
    }
  })
})
