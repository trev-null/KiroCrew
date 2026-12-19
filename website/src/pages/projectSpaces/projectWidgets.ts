/**
 * Project widget contributions (`contributes.projectWidgets`).
 *
 * Turns the widget declarations of the installed apps into the cards and tabs a
 * project draws. The host reads the answer as data and never names a specific app:
 * each widget's `entry` mounts through the same ESM app host a side-panel tab uses,
 * so a second widget-contributing app costs no host change.
 *
 * Mirrors every rule of `src/kiro_crew/apps/manifest_project_widgets.py`, because a
 * manifest can reach the dashboard without passing that check (a hand-edited
 * `app.json`). A bad declaration warns and is skipped: it must never take a
 * project's page down.
 */
import type { InstalledApp } from '../../components/appstore/types'

/** Mirrors `MAX_PROJECT_WIDGETS_PER_APP` in `manifest_project_widgets.py`. */
export const MAX_PROJECT_WIDGETS_PER_APP = 6
/** Mirrors `MAX_PROJECT_WIDGET_TEXT`. */
const MAX_TEXT = 120
const ID_RE = /^[a-z][a-z0-9_-]{0,63}$/
export const WIDGET_SIZES = ['small', 'medium', 'large', 'full'] as const
export type ProjectWidgetSize = typeof WIDGET_SIZES[number]
export const WIDGET_PLACEMENTS = ['overview', 'tab'] as const
export type ProjectWidgetPlacement = typeof WIDGET_PLACEMENTS[number]

/** One `contributes.projectWidgets[]` entry as it arrives from the manifest. */
interface ProjectWidgetDecl {
  id?: unknown
  title?: unknown
  description?: unknown
  icon?: unknown
  entry?: unknown
  size?: unknown
  placement?: unknown
  defaultEnabled?: unknown
}

/** A resolved, ready-to-mount widget. */
export interface ProjectWidget {
  /** `<app>:<widget>`, the key a project stores to hide it. */
  key: string
  appName: string
  widgetId: string
  title: string
  description: string
  icon: string
  entry: string
  size: ProjectWidgetSize
  placement: ProjectWidgetPlacement
  defaultEnabled: boolean
}

/** An installed app that contributes at least one project widget. */
export interface ProjectWidgetApp {
  app: InstalledApp
  widgets: ProjectWidget[]
  /** Whether a new project turns this app on unless the person unticks it. */
  defaultEnabled: boolean
}

export function projectWidgetKey(appName: string, widgetId: string): string {
  return `${appName}:${widgetId}`
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length <= MAX_TEXT ? value : null
}

function readDecl(appName: string, decl: ProjectWidgetDecl, seen: Set<string>): ProjectWidget | null {
  const id = typeof decl.id === 'string' && ID_RE.test(decl.id) ? decl.id : null
  // eslint-disable-next-line no-console -- a refused contribution is invisible otherwise
  if (!id) { console.warn(`[projectWidgets] app ${appName}: widget id is not a storage-safe slug; ignoring`); return null }
  // eslint-disable-next-line no-console -- a refused contribution is invisible otherwise
  if (seen.has(id)) { console.warn(`[projectWidgets] app ${appName}: duplicate widget ${id}; ignoring`); return null }
  seen.add(id)
  const title = text(decl.title)
  const description = decl.description === undefined ? '' : text(decl.description)
  const icon = decl.icon === undefined ? '' : text(decl.icon)
  if (!title?.trim() || description === null || icon === null || typeof decl.entry !== 'string' || !decl.entry) {
    // eslint-disable-next-line no-console -- a refused contribution is invisible otherwise
    console.warn(`[projectWidgets] app ${appName}: widget ${id} is missing a title or entry, or has an over-long label; ignoring`)
    return null
  }
  const size = decl.size === undefined ? 'medium' : decl.size
  const placement = decl.placement === undefined ? 'overview' : decl.placement
  if (!WIDGET_SIZES.includes(size as ProjectWidgetSize) || !WIDGET_PLACEMENTS.includes(placement as ProjectWidgetPlacement)) {
    // eslint-disable-next-line no-console -- a refused contribution is invisible otherwise
    console.warn(`[projectWidgets] app ${appName}: widget ${id} has an unknown size or placement; ignoring`)
    return null
  }
  return {
    key: projectWidgetKey(appName, id),
    appName,
    widgetId: id,
    title,
    description,
    icon,
    entry: decl.entry,
    size: size as ProjectWidgetSize,
    placement: placement as ProjectWidgetPlacement,
    defaultEnabled: decl.defaultEnabled === true,
  }
}

/**
 * Every installed, enabled app that contributes project widgets, in name order (byte
 * order, so every viewer sees one order), each with its valid widgets.
 */
export function resolveProjectWidgetApps(apps: readonly InstalledApp[]): ProjectWidgetApp[] {
  const list = Array.isArray(apps) ? apps : []
  const sorted = [...list].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const out: ProjectWidgetApp[] = []
  for (const app of sorted) {
    if (!app.enabled || app.unavailable) continue
    const contributes = (app.manifest as { contributes?: { projectWidgets?: unknown } } | undefined)?.contributes
    const raw = contributes?.projectWidgets
    if (raw === undefined) continue
    // eslint-disable-next-line no-console -- a refused contribution is invisible otherwise
    if (!Array.isArray(raw)) { console.warn(`[projectWidgets] app ${app.name}: projectWidgets is not an array; ignoring`); continue }
    if (raw.length > MAX_PROJECT_WIDGETS_PER_APP) {
      // eslint-disable-next-line no-console -- a refused contribution is invisible otherwise
      console.warn(`[projectWidgets] app ${app.name}: declares ${raw.length} widgets; only the first ${MAX_PROJECT_WIDGETS_PER_APP} are used`)
    }
    const seen = new Set<string>()
    const widgets = raw.slice(0, MAX_PROJECT_WIDGETS_PER_APP)
      .map(decl => (decl && typeof decl === 'object' ? readDecl(app.name, decl as ProjectWidgetDecl, seen) : null))
      .filter((w): w is ProjectWidget => w !== null)
    if (widgets.length) out.push({ app, widgets, defaultEnabled: widgets.some(w => w.defaultEnabled) })
  }
  return out
}

/** The widgets a project draws: those of the apps it turns on, minus the ones it hides. */
export function projectWidgetsFor(
  widgetApps: readonly ProjectWidgetApp[],
  enabledApps: readonly string[],
  hidden: readonly string[],
): ProjectWidget[] {
  const on = new Set(enabledApps)
  const off = new Set(hidden)
  return widgetApps
    .filter(a => on.has(a.app.name))
    .flatMap(a => a.widgets)
    .filter(w => !off.has(w.key))
}
