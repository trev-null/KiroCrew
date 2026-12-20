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

/** Overview grid columns a card spans, per declared size. The grid is one column
 *  on a phone, two from `md` and four from `xl`, so a size never asks for more
 *  columns than the row has: below `xl`, large and full take the whole row. */
const SPAN: Record<ProjectWidget['size'], string> = {
  small: 'col-span-1',
  medium: 'col-span-1 md:col-span-2',
  large: 'col-span-1 md:col-span-2 xl:col-span-3',
  full: 'col-span-1 md:col-span-2 xl:col-span-4',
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

export default function ProjectWidgetCard({ project, widget, app, onHide }: {
  project: ProjectSpace
  widget: ProjectWidget
  app: InstalledApp
  onHide: () => void
}) {
  const appLabel = app.displayName || app.name
  return (
    <section
      className={`${SPAN[widget.size]} min-w-0 rounded-lg border border-border bg-bg-elevated flex flex-col min-h-[180px] overflow-hidden`}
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
