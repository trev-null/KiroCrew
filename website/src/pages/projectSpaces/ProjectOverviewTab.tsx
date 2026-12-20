/**
 * A project's overview: a row of numbers, the widgets of the apps it turns on, and
 * its most recent threads. The widgets are the apps' own ESM bodies; the host only
 * lays them out, so an app that adds a widget changes nothing here.
 */
import { useNavigate } from 'react-router-dom'
import { LayoutGrid, MessageSquare, Puzzle } from 'lucide-react'
import { Btn, EmptyState, PanelSectionHeader, StatCard } from '../../components/ui'
import Clickable from '../../components/Clickable'
import ErrorNotice from '../../components/ErrorNotice'
import { i18nT } from '../../i18n/t'
import { fmtRelative } from '../../i18n/format'
import { useAppDispatch, useAppSelector } from '../../store'
import { switchSlot } from '../../store/chatSlice'
import type { ChatFolder, ChatSlot } from '../../types'
import type { ProjectSpace } from '../../api/projectSpaces'
import ProjectWidgetCard, { packWidgetSpans } from './ProjectWidgetHost'
import { folderSubtree, projectThreads } from './projectThreads'
import type { ProjectWidget, ProjectWidgetApp } from './projectWidgets'
import { errText, useProjectUpdate } from './useProjectUpdate'

const RECENT_THREADS = 6

export function ThreadRow({ slot, folderName }: { slot: ChatSlot; folderName?: string }) {
  const dispatch = useAppDispatch()
  const navigate = useNavigate()
  const when = slot.last_ts || slot.created
  return (
    <Clickable
      onClick={() => { void dispatch(switchSlot({ key: slot.key })); navigate('/chat') }}
      className="w-full text-left flex items-center gap-3 rounded-md px-3 py-2 hover:bg-bg-hover transition-colors"
      data-testid={`project-thread-${slot.key}`}
    >
      <MessageSquare size={16} className={slot.running ? 'text-accent shrink-0' : 'text-muted shrink-0'} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-text truncate">{slot.title || slot.key}</span>
        {slot.last_message && <span className="block text-[12px] text-muted truncate">{slot.last_message}</span>}
      </span>
      {folderName && <span className="text-[11px] text-muted truncate max-w-[30%]">{folderName}</span>}
      {slot.running
        ? <span className="text-[11px] text-accent">{i18nT('pages.projectSpaces.running')}</span>
        : when ? <span className="text-[11px] text-muted whitespace-nowrap">{fmtRelative(when)}</span> : null}
    </Clickable>
  )
}

export default function ProjectOverviewTab({ project, folders, widgets, widgetApps, onOpenTab }: {
  project: ProjectSpace
  folders: ChatFolder[]
  widgets: ProjectWidget[]
  widgetApps: ProjectWidgetApp[]
  onOpenTab: (tab: string) => void
}) {
  const slots = useAppSelector(s => s.dashboard.slots)
  const subtree = folderSubtree(folders, project.folder_id)
  const threads = projectThreads(slots, subtree)
  const folderName = new Map(folders.map(f => [f.id, f.name]))
  const running = threads.filter(t => t.running).length
  const update = useProjectUpdate(project.id)

  return (
    <div className="space-y-6 pt-4" data-testid="project-space-overview">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <StatCard label={i18nT('pages.projectSpaces.stat_threads')} value={threads.length} onClick={() => onOpenTab('threads')} />
        <StatCard label={i18nT('pages.projectSpaces.stat_running')} value={running} />
        <StatCard label={i18nT('pages.projectSpaces.stat_apps')} value={project.apps.length} onClick={() => onOpenTab('apps')} />
        <StatCard label={i18nT('pages.projectSpaces.stat_bots')} value={project.bots.length} onClick={() => onOpenTab('bots')} />
      </div>

      <section className="space-y-3">
        <PanelSectionHeader
          label={i18nT('pages.projectSpaces.widgets')}
          count={widgets.length}
          trailing={project.hidden_widgets.length > 0
            ? <Btn onClick={() => update.mutate({ hidden_widgets: [] })} busy={update.isPending}>{i18nT('pages.projectSpaces.show_hidden_widgets', { n: project.hidden_widgets.length })}</Btn>
            : undefined}
        />
        <ErrorNotice message={update.isError ? errText(update.error) : ''} onDismiss={() => update.reset()} askAgent testId="project-space-widgets-error" />
        {widgets.length === 0
          ? (
            <EmptyState
              icon={project.apps.length ? <LayoutGrid size={24} /> : <Puzzle size={24} />}
              title={i18nT('pages.projectSpaces.no_widgets_title')}
              subtitle={widgetApps.length ? i18nT('pages.projectSpaces.no_widgets_subtitle') : i18nT('pages.projectSpaces.no_widget_apps')}
              action={<Btn onClick={() => onOpenTab('apps')}>{i18nT('pages.projectSpaces.choose_apps')}</Btn>}
              testId="project-space-no-widgets"
            />
          )
          : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 items-stretch gap-4">
              {(() => {
                const drawn = widgets.flatMap(w => {
                  const app = widgetApps.find(a => a.app.name === w.appName)?.app
                  return app ? [{ w, app }] : []
                })
                const spans = packWidgetSpans(drawn.map(d => d.w.size))
                return drawn.map(({ w, app }, i) => (
                  <ProjectWidgetCard key={w.key} project={project} widget={w} app={app} span={spans[i]} onHide={() => update.mutate({ hidden_widgets: [...project.hidden_widgets, w.key] })} />
                ))
              })()}
            </div>
          )}
      </section>

      <section className="space-y-2">
        <PanelSectionHeader
          label={i18nT('pages.projectSpaces.recent_threads')}
          count={threads.length}
          trailing={threads.length > RECENT_THREADS ? <Btn onClick={() => onOpenTab('threads')}>{i18nT('pages.projectSpaces.see_all_threads')}</Btn> : undefined}
        />
        {threads.length === 0
          ? <div className="text-sm text-muted px-1">{i18nT('pages.projectSpaces.no_threads_yet')}</div>
          : (
            <div className="rounded-lg border border-border divide-y divide-border">
              {threads.slice(0, RECENT_THREADS).map(t => <ThreadRow key={t.key} slot={t} folderName={t.folder_id !== project.folder_id ? folderName.get(t.folder_id ?? '') : undefined} />)}
            </div>
          )}
      </section>
    </div>
  )
}
