/**
 * One project: its header (name, description, repositories, New thread) and its
 * tabs. Overview draws the widgets of the apps the project turns on beside its
 * recent threads; Threads lists every thread and folder under the project; Apps and
 * Bots choose what the project works with; Settings edits and removes it. The tab
 * bar is fixed: a widget declared with `placement: "tab"` opens inside Apps, under a
 * row of its own, so turning on another app never grows the bar.
 */
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, FolderGit2, MessageSquarePlus } from 'lucide-react'
import { Btn, IconButton, SendBtn, ContentSkeleton } from '../../components/ui'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs'
import { TABS_RAIL_ROW_CLASS } from '../../components/ui/tabsPill'
import ErrorNotice from '../../components/ErrorNotice'
import SegmentedControl from '../../components/SegmentedControl'
import { i18nT } from '../../i18n/t'
import { api } from '../../api/client'
import type { ChatFolder } from '../../types'
import { projectSpaceQueryKey, projectSpacesApi } from '../../api/projectSpaces'
import { useInstalledApps } from '../../hooks/panelTabRegistry'
import { projectWidgetsFor, resolveProjectWidgetApps } from './projectWidgets'
import { ProjectWidgetBody } from './ProjectWidgetHost'
import { useNewProjectThread } from './useNewProjectThread'
import ProjectOverviewTab from './ProjectOverviewTab'
import ProjectThreadsTab from './ProjectThreadsTab'
import ProjectAppsTab from './ProjectAppsTab'
import ProjectBotsTab from './ProjectBotsTab'
import ProjectSettingsTab from './ProjectSettingsTab'
import { PROJECT_SPACES_ROUTE, projectSpacePath } from './projectSpaceRoutes'

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const BUILT_IN_TABS = ['overview', 'threads', 'apps', 'bots', 'settings'] as const
const WIDGET_TAB_PREFIX = 'widget-'

export default function ProjectSpaceDetail() {
  const { id = '', tab = 'overview' } = useParams()
  const navigate = useNavigate()
  const project = useQuery({ queryKey: projectSpaceQueryKey(id), queryFn: () => projectSpacesApi.get(id), enabled: !!id })
  const folders = useQuery<ChatFolder[]>({ queryKey: ['chat-folders'], queryFn: () => api.chatFolders() })
  const { apps } = useInstalledApps()
  const widgetApps = useMemo(() => resolveProjectWidgetApps(apps), [apps])
  const newThread = useNewProjectThread()
  const p = project.data
  const widgets = useMemo(
    () => (p ? projectWidgetsFor(widgetApps, p.apps, p.hidden_widgets) : []),
    [p, widgetApps],
  )
  const tabWidgets = widgets.filter(w => w.placement === 'tab')

  if (project.isPending) return <div className="p-6"><ContentSkeleton rows={6} /></div>
  if (project.isError || !p) {
    return (
      <div className="p-6 space-y-3">
        <ErrorNotice message={errText(project.error)} askAgent testId="project-space-load-error" />
        <Btn onClick={() => navigate(PROJECT_SPACES_ROUTE)}><ArrowLeft className="lucide-inline" /> {i18nT('pages.projectSpaces.all_projects')}</Btn>
      </div>
    )
  }

  const widgetTab = tabWidgets.find(w => `${WIDGET_TAB_PREFIX}${w.key}` === tab)
  const known = (BUILT_IN_TABS as readonly string[]).includes(tab) || !!widgetTab
  // An app's own tab lives under Apps, so the bar keeps its five tabs.
  const active = !known ? 'overview' : widgetTab ? 'apps' : tab
  const appsView = widgetTab ? tab : 'apps'
  const folderList = Array.isArray(folders.data) ? folders.data : []

  return (
    <div className="flex-1 min-h-0 flex flex-col" data-testid="project-space-detail">
      <div className="px-4 md:px-6 pt-2 pb-3 flex flex-wrap items-start gap-3">
        <IconButton aria-label={i18nT('pages.projectSpaces.all_projects')} onClick={() => navigate(PROJECT_SPACES_ROUTE)} className="mt-1">
          <ArrowLeft size={16} />
        </IconButton>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold tracking-tight text-text-strong truncate" data-testid="page-title">{p.name}</h1>
          {p.description && <p className="text-sm text-muted mt-1 whitespace-pre-line line-clamp-3">{p.description}</p>}
          {p.repos.length > 0 && (
            <ul className="flex flex-wrap gap-1.5 mt-2" aria-label={i18nT('pages.projectSpaces.repositories')}>
              {p.repos.map(r => (
                <li key={r.path} className="flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[12px] text-muted" title={r.path}>
                  <FolderGit2 className="lucide-inline" />{r.name}
                </li>
              ))}
            </ul>
          )}
        </div>
        <SendBtn onClick={() => newThread.start(p.folder_id)} busy={newThread.pending} disabled={p.folder_present === false}>
          <MessageSquarePlus className="lucide-inline" /> {i18nT('pages.projectSpaces.new_thread')}
        </SendBtn>
      </div>
      <div className="px-4 md:px-6">
        <ErrorNotice message={newThread.error} onDismiss={newThread.clearError} askAgent testId="project-space-new-thread-error" />
        <ErrorNotice
          impact="partial"
          message={p.folder_present === false ? i18nT('pages.projectSpaces.folder_missing') : ''}
          testId="project-space-folder-missing"
        />
      </div>
      <Tabs
        value={active}
        onValueChange={v => navigate(projectSpacePath(p.id, v === 'overview' ? undefined : v), { replace: true })}
        layoutId="project-space-tab"
        className="px-4 md:px-6 pb-8 overflow-y-auto flex-1 min-h-0"
      >
        <div className={TABS_RAIL_ROW_CLASS}>
          <TabsList aria-label={i18nT('pages.projectSpaces.project_sections')}>
            <TabsTrigger value="overview">{i18nT('pages.projectSpaces.tab_overview')}</TabsTrigger>
            <TabsTrigger value="threads">{i18nT('pages.projectSpaces.tab_threads')}</TabsTrigger>
            <TabsTrigger value="apps">{i18nT('pages.projectSpaces.tab_apps')}</TabsTrigger>
            <TabsTrigger value="bots">{i18nT('pages.projectSpaces.tab_bots')}</TabsTrigger>
            <TabsTrigger value="settings">{i18nT('pages.projectSpaces.tab_settings')}</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="overview">
          <ProjectOverviewTab project={p} folders={folderList} widgets={widgets.filter(w => w.placement === 'overview')} widgetApps={widgetApps} onOpenTab={t => navigate(projectSpacePath(p.id, t), { replace: true })} />
        </TabsContent>
        <TabsContent value="threads"><ProjectThreadsTab project={p} folders={folderList} /></TabsContent>
        <TabsContent value="apps">
          {tabWidgets.length > 0 && (
            <div className="flex pt-4" data-testid="project-app-views">
              <SegmentedControl<string>
                layoutId="project-app-view"
                value={appsView}
                onChange={v => navigate(projectSpacePath(p.id, v), { replace: true })}
                ariaLabel={i18nT('pages.projectSpaces.app_views')}
                segments={[
                  { key: 'apps', label: i18nT('pages.projectSpaces.manage_apps') },
                  ...tabWidgets.map(w => ({ key: `${WIDGET_TAB_PREFIX}${w.key}`, label: w.title })),
                ]}
              />
            </div>
          )}
          {widgetTab ? (() => {
            const app = widgetApps.find(a => a.app.name === widgetTab.appName)?.app
            return app ? <div className="min-h-[60vh] pt-4"><ProjectWidgetBody project={p} widget={widgetTab} app={app} placement="tab" /></div> : null
          })() : <ProjectAppsTab project={p} widgetApps={widgetApps} />}
        </TabsContent>
        <TabsContent value="bots"><ProjectBotsTab project={p} /></TabsContent>
        <TabsContent value="settings"><ProjectSettingsTab project={p} /></TabsContent>
      </Tabs>
    </div>
  )
}
