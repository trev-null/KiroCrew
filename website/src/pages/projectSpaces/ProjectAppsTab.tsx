/**
 * The apps a project turns on. Only installed apps that contribute project widgets
 * are listed; turning one on draws its widgets on this project and no other. The
 * App Store is one click away for an app not installed yet.
 */
import { useNavigate } from 'react-router-dom'
import { Store } from 'lucide-react'
import { Btn, EmptyState, PanelSectionHeader, Toggle } from '../../components/ui'
import ErrorNotice from '../../components/ErrorNotice'
import { i18nT } from '../../i18n/t'
import { appIcon } from '../../apps/appIcons'
import type { ProjectSpace } from '../../api/projectSpaces'
import type { ProjectWidgetApp } from './projectWidgets'
import { errText, useProjectUpdate } from './useProjectUpdate'

export default function ProjectAppsTab({ project, widgetApps }: { project: ProjectSpace; widgetApps: ProjectWidgetApp[] }) {
  const navigate = useNavigate()
  const update = useProjectUpdate(project.id)
  const on = new Set(project.apps)
  // An app the project turned on that is no longer installed or enabled keeps its
  // place in the record, so reinstalling it brings its widgets back.
  const missing = project.apps.filter(name => !widgetApps.some(a => a.app.name === name))

  const setApp = (name: string, enabled: boolean) => {
    const next = enabled ? [...project.apps, name] : project.apps.filter(n => n !== name)
    update.mutate({ apps: next })
  }

  return (
    <div className="space-y-4 pt-4" data-testid="project-space-apps">
      <PanelSectionHeader
        label={i18nT('pages.projectSpaces.apps')}
        count={project.apps.length}
        trailing={<Btn onClick={() => navigate('/apps')}><Store className="lucide-inline" /> {i18nT('pages.projectSpaces.browse_app_store')}</Btn>}
      />
      <p className="text-sm text-muted">{i18nT('pages.projectSpaces.apps_hint')}</p>
      <ErrorNotice message={update.isError ? errText(update.error) : ''} onDismiss={() => update.reset()} askAgent testId="project-space-apps-error" />
      {widgetApps.length === 0
        ? <EmptyState icon={<Store size={24} />} title={i18nT('pages.projectSpaces.no_widget_apps_title')} subtitle={i18nT('pages.projectSpaces.no_widget_apps')} testId="project-space-no-apps" />
        : (
          <ul className="rounded-lg border border-border divide-y divide-border">
            {widgetApps.map(({ app, widgets }) => (
              <li key={app.name} className="flex items-start gap-3 px-3 py-3">
                <span className="text-muted mt-0.5">{appIcon(widgets[0]?.icon)}</span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-text">{app.displayName || app.name}</div>
                  {app.manifest?.description && <div className="text-[12px] text-muted line-clamp-2">{app.manifest.description}</div>}
                  <ul className="mt-1.5 flex flex-wrap gap-1.5">
                    {widgets.map(w => (
                      <li key={w.key} className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted">
                        {w.placement === 'tab' ? i18nT('pages.projectSpaces.widget_opens_here', { title: w.title }) : w.title}
                      </li>
                    ))}
                  </ul>
                </div>
                <Toggle
                  checked={on.has(app.name)}
                  onChange={v => setApp(app.name, v)}
                  busy={update.isPending}
                  label={i18nT('pages.projectSpaces.turn_on_app', { name: app.displayName || app.name })}
                />
              </li>
            ))}
          </ul>
        )}
      {missing.length > 0 && (
        <p className="text-[12px] text-muted">{i18nT('pages.projectSpaces.apps_not_installed', { names: missing.join(', ') })}</p>
      )}
    </div>
  )
}
