/**
 * New project: a name, an optional description, the repositories the work happens
 * in, the apps it turns on and the Bots it works with.
 *
 * The apps offered are the installed apps that contribute project widgets; an app
 * that marks a widget `defaultEnabled` starts ticked. The server files the
 * project's folder on the first repository and one folder per further repository
 * beneath it, so threads opened in the project start in the right directory.
 */
import { useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FolderGit2, Plus, X } from 'lucide-react'
import Modal from '../../components/Modal'
import ProjectPicker from '../../components/ProjectPicker'
import ErrorNotice from '../../components/ErrorNotice'
import { Btn, Checkbox, IconButton, Input, SendBtn } from '../../components/ui'
import { i18nT } from '../../i18n/t'
import { membersRosterQuery } from '../../api/membersQuery'
import { PROJECT_SPACES_QUERY_KEY, projectSpacesApi, type ProjectSpace } from '../../api/projectSpaces'
import { useInstalledApps } from '../../hooks/panelTabRegistry'
import { resolveProjectWidgetApps } from './projectWidgets'
import { useBotLabel } from './useBotLabel'

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export default function ProjectSpaceCreateDialog({ open, onClose, onCreated }: {
  open: boolean
  onClose: () => void
  onCreated: (project: ProjectSpace) => void
}) {
  const queryClient = useQueryClient()
  const { apps } = useInstalledApps()
  const widgetApps = useMemo(() => resolveProjectWidgetApps(apps), [apps])
  const roster = useQuery({ ...membersRosterQuery, enabled: open })
  const botLabel = useBotLabel(open)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [repos, setRepos] = useState<string[]>([])
  const [repoDraft, setRepoDraft] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const pickerAnchor = useRef<HTMLButtonElement>(null)
  // `null` until the person touches the app list: the defaults follow the
  // installed apps until then, so an app installed while the dialog is open is
  // still offered ticked.
  const [appChoice, setAppChoice] = useState<Set<string> | null>(null)
  const [bots, setBots] = useState<Set<string>>(new Set())
  const chosenApps = appChoice ?? new Set(widgetApps.filter(a => a.defaultEnabled).map(a => a.app.name))
  const dirty = !!(name || description || repos.length || repoDraft || bots.size || appChoice)

  const create = useMutation({
    mutationFn: () => projectSpacesApi.create({
      name,
      description,
      repos: repoDraft.trim() ? [...repos, repoDraft.trim()] : repos,
      apps: widgetApps.map(a => a.app.name).filter(n => chosenApps.has(n)),
      bots: [...bots],
    }),
    onSuccess: project => {
      void queryClient.invalidateQueries({ queryKey: PROJECT_SPACES_QUERY_KEY })
      void queryClient.invalidateQueries({ queryKey: ['chat-folders'] })
      reset()
      onCreated(project)
    },
  })

  function reset() {
    setName(''); setDescription(''); setRepos([]); setRepoDraft(''); setAppChoice(null); setBots(new Set())
    create.reset()
  }

  function addRepo(path: string) {
    const clean = path.trim()
    if (clean && !repos.includes(clean)) setRepos([...repos, clean])
    setRepoDraft('')
  }

  function toggle(set: Set<string>, value: string): Set<string> {
    const next = new Set(set)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    return next
  }

  const close = () => { if (!create.isPending) { reset(); onClose() } }

  return (
    <Modal
      open={open}
      onClose={close}
      title={i18nT('pages.projectSpaces.new_project')}
      maxWidth={640}
      guardAccidentalDismiss={dirty}
      dismissDisabled={create.isPending}
      footer={
        <div className="flex justify-end gap-2">
          <Btn onClick={close} disabled={create.isPending}>{i18nT('pages.projectSpaces.cancel')}</Btn>
          <SendBtn onClick={() => create.mutate()} disabled={!name.trim()} busy={create.isPending}>
            {i18nT('pages.projectSpaces.create_project')}
          </SendBtn>
        </div>
      }
    >
      <div className="space-y-5" data-testid="project-space-create">
        <label className="block space-y-1.5">
          <span className="block text-sm font-medium text-text">{i18nT('pages.projectSpaces.name')}</span>
          <Input className="w-full" autoFocus value={name} maxLength={100} onChange={e => setName(e.target.value)} placeholder={i18nT('pages.projectSpaces.name_placeholder')} />
        </label>
        <label className="block space-y-1.5">
          <span className="block text-sm font-medium text-text">{i18nT('pages.projectSpaces.description_optional')}</span>
          <textarea
            aria-label={i18nT('pages.projectSpaces.description_optional')}
            className="w-full bg-bg-elevated border border-border rounded-md px-3 py-2 text-text text-sm outline-hidden focus-ring resize-y min-h-[72px]"
            value={description}
            maxLength={2000}
            onChange={e => setDescription(e.target.value)}
            placeholder={i18nT('pages.projectSpaces.description_placeholder')}
          />
        </label>

        <section className="space-y-2">
          <div>
            <div className="text-sm font-medium text-text">{i18nT('pages.projectSpaces.repositories')}</div>
            <div className="text-sm text-muted">{i18nT('pages.projectSpaces.repositories_hint')}</div>
          </div>
          {repos.length > 0 && (
            <ul className="space-y-1">
              {repos.map((path, index) => (
                <li key={path} className="flex items-center gap-2 rounded-md border border-border bg-bg-elevated px-2.5 py-1.5 text-sm">
                  <FolderGit2 size={14} className="text-muted shrink-0" />
                  <span className="font-mono truncate flex-1" title={path}>{path}</span>
                  {index === 0 && <span className="text-[11px] text-muted">{i18nT('pages.projectSpaces.primary')}</span>}
                  <IconButton aria-label={i18nT('pages.projectSpaces.remove_repository', { path })} onClick={() => setRepos(repos.filter(p => p !== path))}>
                    <X size={14} />
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
          <div className="flex gap-2">
            <Input
              className="flex-1 font-mono"
              value={repoDraft}
              onChange={e => setRepoDraft(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addRepo(repoDraft) } }}
              placeholder={i18nT('pages.projectSpaces.repository_path_placeholder')}
              aria-label={i18nT('pages.projectSpaces.repository_path')}
            />
            <Btn ref={pickerAnchor} onClick={() => setPickerOpen(true)}>{i18nT('pages.projectSpaces.browse')}</Btn>
            <Btn onClick={() => addRepo(repoDraft)} disabled={!repoDraft.trim()} aria-label={i18nT('pages.projectSpaces.add_repository')}>
              <Plus size={14} />
            </Btn>
          </div>
          <ProjectPicker open={pickerOpen} onOpenChange={setPickerOpen} anchorRef={pickerAnchor} onSelect={path => { addRepo(path); setPickerOpen(false) }} />
        </section>

        <section className="space-y-2">
          <div>
            <div className="text-sm font-medium text-text">{i18nT('pages.projectSpaces.apps')}</div>
            <div className="text-sm text-muted">{i18nT('pages.projectSpaces.apps_create_hint')}</div>
          </div>
          {widgetApps.length === 0
            ? <div className="text-sm text-muted">{i18nT('pages.projectSpaces.no_widget_apps')}</div>
            : (
              <ul className="space-y-1.5">
                {widgetApps.map(({ app, widgets }) => (
                  <li key={app.name}>
                    <label htmlFor={`project-space-app-${app.name}`} className="flex items-start gap-2.5 cursor-pointer">
                      <Checkbox id={`project-space-app-${app.name}`} checked={chosenApps.has(app.name)} onChange={() => setAppChoice(toggle(chosenApps, app.name))} />
                      <span className="min-w-0">
                        <span className="block text-sm text-text">{app.displayName || app.name}</span>
                        <span className="block text-[12px] text-muted truncate">{widgets.map(w => w.title).join(' · ')}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
        </section>

        <section className="space-y-2">
          <div>
            <div className="text-sm font-medium text-text">{i18nT('pages.projectSpaces.bots')}</div>
            <div className="text-sm text-muted">{i18nT('pages.projectSpaces.bots_create_hint')}</div>
          </div>
          {roster.isError && <ErrorNotice impact="partial" message={errText(roster.error)} testId="project-space-create-roster-error" />}
          {(roster.data ?? []).length === 0 && !roster.isPending && !roster.isError
            ? <div className="text-sm text-muted">{i18nT('pages.projectSpaces.no_bots_yet')}</div>
            : (
              <div className="flex flex-wrap gap-2">
                {(roster.data ?? []).map(row => (
                  <label key={row.slug} className="flex items-center gap-2 rounded-md border border-border px-2.5 py-1 text-sm cursor-pointer">
                    <Checkbox checked={bots.has(row.name)} onChange={() => setBots(toggle(bots, row.name))} />
                    {botLabel(row.name)}
                  </label>
                ))}
              </div>
            )}
        </section>

        {/* No hand-off: the hand-off navigates away and this dialog holds the
            unsaved name, description, repositories and choices above. */}
        <ErrorNotice message={create.isError ? errText(create.error) : ''} testId="project-space-create-error" />
      </div>
    </Modal>
  )
}
