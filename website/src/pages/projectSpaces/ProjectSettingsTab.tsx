/**
 * A project's settings: its name and description, its repositories (add one, take
 * one off), and removing the project. Taking a repository off or removing the
 * project keeps every folder and thread in the sidebar: a project is a view over
 * the person's work, never its owner.
 */
import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { FolderGit2, Plus, Trash2, X } from 'lucide-react'
import { Btn, IconButton, Input, PanelSectionHeader, SendBtn } from '../../components/ui'
import ErrorNotice from '../../components/ErrorNotice'
import ProjectPicker from '../../components/ProjectPicker'
import { useConfirm } from '../../components/ConfirmDialog'
import { i18nT } from '../../i18n/t'
import {
  PROJECT_SPACES_QUERY_KEY,
  projectSpaceQueryKey,
  projectSpacesApi,
  type ProjectSpace,
} from '../../api/projectSpaces'
import { PROJECT_SPACES_ROUTE } from './projectSpaceRoutes'
import { errText, useProjectUpdate } from './useProjectUpdate'

export default function ProjectSettingsTab({ project }: { project: ProjectSpace }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { confirm, confirmDialog } = useConfirm()
  const update = useProjectUpdate(project.id)
  const [name, setName] = useState(project.name)
  const [description, setDescription] = useState(project.description)
  const [repoDraft, setRepoDraft] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const pickerAnchor = useRef<HTMLButtonElement>(null)
  const dirty = name !== project.name || description !== project.description

  const addRepo = useMutation({
    mutationFn: (path: string) => projectSpacesApi.addRepo(project.id, path),
    onSuccess: saved => {
      setRepoDraft('')
      queryClient.setQueryData(projectSpaceQueryKey(project.id), saved)
      void queryClient.invalidateQueries({ queryKey: PROJECT_SPACES_QUERY_KEY })
      void queryClient.invalidateQueries({ queryKey: ['chat-folders'] })
    },
  })
  const remove = useMutation({
    mutationFn: () => projectSpacesApi.remove(project.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: PROJECT_SPACES_QUERY_KEY })
      navigate(PROJECT_SPACES_ROUTE)
    },
  })

  const removeRepo = async (path: string, repoName: string) => {
    const ok = await confirm({
      title: i18nT('pages.projectSpaces.remove_repository_title', { name: repoName }),
      body: i18nT('pages.projectSpaces.remove_repository_body'),
      confirmLabel: i18nT('pages.projectSpaces.remove_repository_confirm'),
    })
    if (ok) update.mutate({ repos: project.repos.map(r => r.path).filter(p => p !== path) })
  }
  const removeProject = async () => {
    const ok = await confirm({
      title: i18nT('pages.projectSpaces.delete_project_title', { name: project.name }),
      body: i18nT('pages.projectSpaces.delete_project_body'),
      confirmLabel: i18nT('pages.projectSpaces.delete_project_confirm'),
    })
    if (ok) remove.mutate()
  }

  return (
    <div className="space-y-8 pt-4 max-w-2xl" data-testid="project-space-settings">
      <section className="space-y-3">
        <PanelSectionHeader label={i18nT('pages.projectSpaces.details')} />
        <label className="block space-y-1.5">
          <span className="block text-sm font-medium text-text">{i18nT('pages.projectSpaces.name')}</span>
          <Input className="w-full" value={name} maxLength={100} onChange={e => setName(e.target.value)} />
        </label>
        <label className="block space-y-1.5">
          <span className="block text-sm font-medium text-text">{i18nT('pages.projectSpaces.description_optional')}</span>
          <textarea
            aria-label={i18nT('pages.projectSpaces.description_optional')}
            className="w-full bg-bg-elevated border border-border rounded-md px-3 py-2 text-text text-sm outline-hidden focus-ring resize-y min-h-[96px]"
            value={description}
            maxLength={2000}
            onChange={e => setDescription(e.target.value)}
          />
        </label>
        <div className="flex gap-2">
          <SendBtn onClick={() => update.mutate({ name, description })} disabled={!dirty || !name.trim()} busy={update.isPending}>
            {i18nT('pages.projectSpaces.save')}
          </SendBtn>
          {dirty && <Btn onClick={() => { setName(project.name); setDescription(project.description) }}>{i18nT('pages.projectSpaces.discard')}</Btn>}
        </div>
        {/* No hand-off: the name and description above may be unsaved edits. */}
        <ErrorNotice message={update.isError ? errText(update.error) : ''} onDismiss={() => update.reset()} testId="project-space-settings-error" />
      </section>

      <section className="space-y-3">
        <PanelSectionHeader label={i18nT('pages.projectSpaces.repositories')} count={project.repos.length} />
        <p className="text-sm text-muted">{i18nT('pages.projectSpaces.repositories_settings_hint')}</p>
        <ul className="space-y-1">
          {project.repos.map(r => (
            <li key={r.path} className="flex items-center gap-2 rounded-md border border-border bg-bg-elevated px-2.5 py-1.5 text-sm">
              <FolderGit2 size={14} className="text-muted shrink-0" />
              <span className="font-medium">{r.name}</span>
              <span className="font-mono text-muted truncate flex-1" title={r.path}>{r.path}</span>
              <IconButton aria-label={i18nT('pages.projectSpaces.remove_repository', { path: r.path })} onClick={() => { void removeRepo(r.path, r.name) }}>
                <X size={14} />
              </IconButton>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Input
            className="flex-1 min-w-48 font-mono"
            value={repoDraft}
            onChange={e => setRepoDraft(e.target.value)}
            placeholder={i18nT('pages.projectSpaces.repository_path_placeholder')}
            aria-label={i18nT('pages.projectSpaces.repository_path')}
          />
          <Btn ref={pickerAnchor} onClick={() => setPickerOpen(true)}>{i18nT('pages.projectSpaces.browse')}</Btn>
          <Btn onClick={() => addRepo.mutate(repoDraft.trim())} disabled={!repoDraft.trim()} busy={addRepo.isPending}>
            <Plus className="lucide-inline" /> {i18nT('pages.projectSpaces.add_repository')}
          </Btn>
        </div>
        <ProjectPicker open={pickerOpen} onOpenChange={setPickerOpen} anchorRef={pickerAnchor} onSelect={path => { setPickerOpen(false); addRepo.mutate(path) }} />
        {/* No hand-off: the repository path typed above is unsaved. */}
        <ErrorNotice message={addRepo.isError ? errText(addRepo.error) : ''} onDismiss={() => addRepo.reset()} testId="project-space-add-repo-error" />
      </section>

      <section className="space-y-3">
        <PanelSectionHeader label={i18nT('pages.projectSpaces.danger_zone')} />
        <p className="text-sm text-muted">{i18nT('pages.projectSpaces.delete_project_body')}</p>
        <Btn danger onClick={() => { void removeProject() }} busy={remove.isPending}>
          <Trash2 className="lucide-inline" /> {i18nT('pages.projectSpaces.delete_project')}
        </Btn>
        <ErrorNotice message={remove.isError ? errText(remove.error) : ''} onDismiss={() => remove.reset()} askAgent testId="project-space-delete-error" />
      </section>
      {confirmDialog}
    </div>
  )
}
