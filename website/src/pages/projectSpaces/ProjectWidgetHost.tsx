/**
 * One app widget on a project: the host draws the frame (title, icon, hide) and
 * mounts the app's `entry` inside it through the ordinary ESM `AppHost`, wrapped in
 * the SDK's `ProjectSpaceContext` so the widget reads which project it serves.
 *
 * A crashed widget is contained by `AppHost`'s own error boundary and leaves the
 * rest of the overview drawn.
 */
import { useMemo } from 'react'
import { EyeOff } from 'lucide-react'
import AppHost from '../../components/AppHost'
import { IconButton } from '../../components/ui'
import { i18nT } from '../../i18n/t'
import { appIcon } from '../../apps/appIcons'
import { ProjectSpaceContext, type AppProjectSpace } from '../../app-sdk/projectSpace'
import type { InstalledApp } from '../../components/appstore/types'
import type { ProjectSpace } from '../../api/projectSpaces'
import type { ProjectWidget } from './projectWidgets'

/** Columns a size asks for on the two-column (`md`) and four-column (`xl`) grid. */
const WANT: Record<ProjectWidget['size'], { md: number; xl: number }> = {
  small: { md: 1, xl: 1 },
  medium: { md: 2, xl: 2 },
  large: { md: 2, xl: 3 },
  full: { md: 2, xl: 4 },
}
// Whole class names, so the build keeps each of them.
const MD_SPAN = ['', 'md:col-span-1', 'md:col-span-2'] as const
const XL_SPAN = ['', 'xl:col-span-1', 'xl:col-span-2', 'xl:col-span-3', 'xl:col-span-4'] as const

/**
 * Packs widgets into rows in their order and widens the last one of each row to
 * the row's end, so no row stops short and leaves a hole beside it. Returns each
 * widget's span per grid width, `[md, xl]`.
 */
export function packWidgetSpans(sizes: readonly ProjectWidget['size'][]): Array<{ md: number; xl: number }> {
  const out = sizes.map(size => ({ ...WANT[size] }))
  for (const [key, cols] of [['md', 2], ['xl', 4]] as const) {
    let used = 0
    let rowEnd = -1
    out.forEach((span, i) => {
      if (used + span[key] > cols) {
        if (rowEnd >= 0) out[rowEnd][key] += cols - used
        used = 0
      }
      used += span[key]
      rowEnd = i
      if (used === cols) { used = 0; rowEnd = -1 }
    })
    if (rowEnd >= 0 && used > 0) out[rowEnd][key] += cols - used
  }
  return out
}

export function widgetSpanClass(span: { md: number; xl: number }): string {
  return `col-span-1 ${MD_SPAN[span.md]} ${XL_SPAN[span.xl]}`
}

export function useAppProjectSpace(project: ProjectSpace, placement: AppProjectSpace['placement']): AppProjectSpace {
  return useMemo(() => ({
    id: project.id,
    name: project.name,
    description: project.description,
    folderId: project.folder_id,
    repos: project.repos.map(r => ({ path: r.path, name: r.name, folderId: r.folder_id })),
    placement,
  }), [project, placement])
}

/** The widget's body alone: used by a card and by a widget's own tab. */
export function ProjectWidgetBody({ project, widget, app, placement }: {
  project: ProjectSpace
  widget: ProjectWidget
  app: InstalledApp
  placement: AppProjectSpace['placement']
}) {
  const value = useAppProjectSpace(project, placement)
  return (
    <ProjectSpaceContext.Provider value={value}>
      {/* No session key: a widget serves a project, not one chat, so its requests
          carry the app's own identity, as a routed page's do. */}
      <AppHost app={app} entry={widget.entry} active />
    </ProjectSpaceContext.Provider>
  )
}

export default function ProjectWidgetCard({ project, widget, app, span, onHide }: {
  project: ProjectSpace
  widget: ProjectWidget
  app: InstalledApp
  /** The columns `packWidgetSpans` gave this card. */
  span: { md: number; xl: number }
  onHide: () => void
}) {
  const appLabel = app.displayName || app.name
  return (
    <section
      className={`${widgetSpanClass(span)} min-w-0 rounded-lg border border-border bg-bg-elevated flex flex-col min-h-[180px] overflow-hidden`}
      aria-label={widget.title}
      data-testid={`project-widget-${widget.key}`}
    >
      <header className="flex items-start gap-2 px-3 py-2 border-b border-border">
        <span className="text-muted shrink-0 mt-0.5">{appIcon(widget.icon)}</span>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2 min-w-0">
            <span className="text-sm font-medium text-text truncate">{widget.title}</span>
            {/* The app's name only when the title does not already say it. */}
            {appLabel !== widget.title && <span className="text-[11px] text-muted truncate shrink-[2]">{appLabel}</span>}
          </div>
          {widget.description && <div className="text-[12px] text-muted line-clamp-2" title={widget.description}>{widget.description}</div>}
        </div>
        <IconButton aria-label={i18nT('pages.projectSpaces.hide_widget', { title: widget.title })} onClick={onHide}>
          <EyeOff size={14} />
        </IconButton>
      </header>
      <div className="flex-1 min-h-0 min-w-0 overflow-auto p-3">
        <ProjectWidgetBody project={project} widget={widget} app={app} placement="overview" />
      </div>
    </section>
  )
}
