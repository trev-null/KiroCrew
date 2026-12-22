import { describe, expect, it } from 'vitest'
import { STOCK_LOGO, portalBranding } from './branding'

describe('portal branding', () => {
  it('is the product name and the stock mascot mark, with the stock white label', () => {
    const branding = portalBranding('Kiro Crew')
    expect(branding).toEqual({ botName: 'Kiro Crew', avatar: STOCK_LOGO })
    expect(branding.whiteLabel).toBeUndefined()
  })
})
