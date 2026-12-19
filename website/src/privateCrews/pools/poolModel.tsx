/**
 * What the runner pool screens share: a runner's facts as a person reads them
 * (the server's `facts_label`), a lease's state as a badge, and a wait in
 * seconds as a short duration.
 */
import { Badge } from '../../components/ui'
import { fmtElapsed } from '../../i18n/format'
import { i18nT } from '../../i18n/t'
import type { LeaseState, RunnerFacts } from '../types'

const OS_NAMES: Record<string, string> = { macos: 'macOS', linux: 'Linux', windows: 'Windows' }

/** `arm64 · macOS 15 · 2 GPU`, the same label the server gives a pool's targets. */
export function factsLabel(facts: RunnerFacts | null | undefined): string {
  if (!facts) return ''
  const parts: string[] = []
  if (facts.arch) parts.push(String(facts.arch))
  if (facts.os) {
    const shown = OS_NAMES[String(facts.os)] ?? String(facts.os)
    parts.push(facts.os_version ? `${shown} ${String(facts.os_version)}` : shown)
  }
  if (facts.gpu) parts.push(i18nT('privateCrews.pools.gpu', { n: String(facts.gpu) }))
  return parts.join(' · ')
}

/** A wait or an age in seconds, or an em dash when there is none. */
export function seconds(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : fmtElapsed(value * 1000, { wholeSeconds: value >= 10 })
}

const STATE_VARIANT: Record<LeaseState, 'ok' | 'err' | 'warn' | 'aim' | 'muted'> = {
  waiting: 'warn',
  starting: 'aim',
  active: 'ok',
  held: 'aim',
  saving: 'aim',
  parked: 'muted',
  ended: 'muted',
  failed: 'err',
}

export function leaseStateLabel(state: LeaseState): string {
  switch (state) {
    case 'waiting': return i18nT('privateCrews.leaseState.waiting')
    case 'starting': return i18nT('privateCrews.leaseState.starting')
    case 'active': return i18nT('privateCrews.leaseState.active')
    case 'held': return i18nT('privateCrews.leaseState.held')
    case 'saving': return i18nT('privateCrews.leaseState.saving')
    case 'parked': return i18nT('privateCrews.leaseState.parked')
    case 'failed': return i18nT('privateCrews.leaseState.failed')
    default: return i18nT('privateCrews.leaseState.ended')
  }
}

export function LeaseStateBadge({ state }: { state: LeaseState }) {
  return <Badge variant={STATE_VARIANT[state] ?? 'muted'} data-testid="lease-state">{leaseStateLabel(state)}</Badge>
}
