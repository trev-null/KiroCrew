/**
 * Private Shared Crews servers this gateway connected to: the list and signing in
 * on a server, over `handlers/private_servers.py`. A server hosts no Kiro: it
 * signs the person in and lends this gateway its runner pools.
 *
 * Owner-only reads. A build that keeps the feature off (404 `PRIVATE_SERVERS_OFF`)
 * or a session that is not the owner (403 `owner_only`) reads as `hidden`, so the
 * section renders nothing there, as the Shared with me card does. So does a read
 * that got no answer at all (the gateway is down, which the page says elsewhere).
 */
import { useQuery } from '@tanstack/react-query'
import { api, ApiError, type PrivateServer } from '../api/client'
import { parseErrorCode } from '../utils/errorReport'
import { isElectron } from '../lib/electron'
import { i18nT } from '../i18n/t'

export const PRIVATE_SERVERS_KEY = ['private-servers'] as const

/** How often the connect dialog asks whether the sign-in in the other tab finished. */
export const CONNECT_STATUS_POLL_MS = 1_500

const HIDDEN_CODES = new Set(['PRIVATE_SERVERS_OFF', 'owner_only'])

/** The refusal code of a failed call, or `''`. */
export function privateServerErrorCode(err: unknown): string {
  return parseErrorCode(err instanceof ApiError ? err.body : undefined) ?? ''
}

function hiddenBy(err: unknown): boolean {
  return !(err instanceof ApiError) || HIDDEN_CODES.has(privateServerErrorCode(err))
}

export function usePrivateServers(enabled = true): {
  hidden: boolean
  loading: boolean
  servers: PrivateServer[]
  error: unknown
} {
  const q = useQuery({
    queryKey: PRIVATE_SERVERS_KEY,
    queryFn: () => api.privateServers(),
    enabled,
    retry: (count, err) => !hiddenBy(err) && count < 1,
  })
  const hidden = !enabled || (q.isError && !q.data && hiddenBy(q.error))
  return {
    hidden,
    loading: q.isPending && enabled,
    servers: q.data?.servers ?? [],
    error: hidden ? null : q.error,
  }
}

/** The origin the gateway sends the sign-in back to: this page's own. The gateway
 *  takes it only when it is loopback, and otherwise has the server show a code. */
export function connectOrigin(): string {
  return window.location.origin
}

/** A dashboard on loopback gets the code back by itself; anywhere else (a phone, a
 *  browser on another computer) the person types it. Said up front, so the
 *  dialog shows the code field before the server does. */
export function expectsPastedCode(hostname: string = window.location.hostname): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return !(host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host))
}

export type TabResult = { ok: true } | { ok: false; error: string }

/**
 * Open what `getUrl` answers in a new tab, from inside a click.
 *
 * A browser blocks a `window.open` made after an await, so the tab is opened at
 * once on a blank page with its opener cut and sent on when the gateway answered,
 * or closed when it refused. The desktop app hands every `window.open` to the
 * system browser and has no blocker, so there the address is opened once known.
 * Never throws.
 */
export async function openInNewTab(getUrl: () => Promise<string>): Promise<TabResult> {
  if (isElectron) {
    try {
      window.open(await getUrl(), '_blank', 'noopener')
      return { ok: true }
    } catch (err) {
      return { ok: false, error: privateServerErrorCode(err) || 'UNAVAILABLE' }
    }
  }
  const tab = window.open('about:blank', '_blank')
  if (!tab) return { ok: false, error: 'POPUP_BLOCKED' }
  try {
    tab.opener = null
  } catch { /* already cut */ }
  try {
    tab.location.replace(await getUrl())
    return { ok: true }
  } catch (err) {
    tab.close()
    return { ok: false, error: privateServerErrorCode(err) || 'UNAVAILABLE' }
  }
}

/** Plain text for a refusal the private server routes answer. */
export function privateServerRefusalText(code: string, fallback?: string): string {
  switch (code) {
    case 'INVALID_URL': return i18nT('components.privateServers.refusal_invalid_url')
    case 'NOT_A_SERVER': return i18nT('components.privateServers.refusal_not_a_server')
    case 'UNREACHABLE': return i18nT('components.privateServers.refusal_unreachable')
    case 'SIGNED_OUT': return i18nT('components.privateServers.refusal_signed_out')
    case 'FLOW_EXPIRED': return i18nT('components.privateServers.refusal_flow_expired')
    case 'INVALID_CODE': return i18nT('components.privateServers.refusal_invalid_code')
    case 'ACCESS_DENIED': return i18nT('components.privateServers.refusal_declined')
    case 'TOO_MANY_SERVERS': return i18nT('components.privateServers.refusal_too_many')
    case 'POPUP_BLOCKED': return i18nT('components.relayCrews.refusal_popup_blocked')
    default: return fallback || i18nT('components.privateServers.refusal_generic')
  }
}
