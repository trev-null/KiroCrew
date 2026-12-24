/**
 * Every thread and folder under a project, grouped by folder: the project's own
 * folder first, then its repository folders, then any folder the person made under
 * it. A thread is started in a folder so it opens in that folder's repository, and
 * a new folder is filed under the project's own.
 */
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { FolderGit2, FolderPlus, Folder, MessageSquarePlus } from 'lucide-react'
import { Btn, IconButton, Input, PanelSectionHeader } from '../../components/ui'
import ErrorNotice from '../../components/ErrorNotice'
import { i18nT } from '../../i18n/t'
import { api } from '../../api/client'
import { useAppSelector } from '../../store'
import type { ChatFolder } from '../../types'
import type { ProjectSpace } from '../../api/projectSpaces'
import { ThreadRow } from './ProjectOverviewTab'
import { folderSubtree, projectThreads } from './projectThreads'
import { useNewProjectThread } from './useNewProjectThread'
import { errText } from './useProjectUpdate'

export default function ProjectThreadsTab({ project, folders }: { project: ProjectSpace; folders: ChatFolder[] }) {
  const slots = useAppSelector(s => s.dashboard.slots)
  const queryClient = useQueryClient()
  const newThread = useNewProjectThread()
  const [folderDraft, setFolderDraft] = useState('')
  const subtree = folderSubtree(folders, project.folder_id)
  const threads = projectThreads(slots, subtree)
  const repoFolders = new Map(project.repos.map(r => [r.folder_id, r]))
  // The project's folder, then its repositories in the project's order, then the rest.
  const ordered = [
    ...folders.filter(f => f.id === project.folder_id),
    ...project.repos.map(r => folders.find(f => f.id === r.folder_id && f.id !== project.folder_id)).filter((f): f is ChatFolder => !!f),
    ...folders.filter(f => subtree.has(f.id) && f.id !== project.folder_id && !repoFolders.has(f.id)),
  ]
  const createFolder = useMutation({
    mutationFn: (name: string) => api.createChatFolder(name, project.folder_id),
    onSuccess: () => { setFolderDraft(''); void queryClient.invalidateQueries({ queryKey: ['chat-folders'] }) },
  })

  return (
    <div className="space-y-6 pt-4" data-testid="project-space-threads">
      <ErrorNotice message={newThread.error} onDismiss={newThread.clearError} askAgent testId="project-space-threads-new-error" />
      {ordered.map(folder => {
        const mine = threads.filter(t => t.folder_id === folder.id)
        const repo = repoFolders.get(folder.id)
        return (
          <section key={folder.id} className="space-y-2" aria-label={folder.name}>
            <PanelSectionHeader
              label={folder.id === project.folder_id ? i18nT('pages.projectSpaces.project_folder', { name: folder.name }) : folder.name}
              count={mine.length}
              trailing={
                <IconButton
                  aria-label={i18nT('pages.projectSpaces.new_thread_in', { name: folder.name })}
                  onClick={() => newThread.start(folder.id)}
                  disabled={newThread.pending}
                >
                  <MessageSquarePlus size={16} />
                </IconButton>
              }
            />
            {(repo || folder.project_dir) && (
              <div className="flex items-center gap-1.5 text-[12px] text-muted font-mono px-1" title={repo?.path || folder.project_dir}>
                {repo ? <FolderGit2 className="lucide-inline" /> : <Folder className="lucide-inline" />}
                <span className="truncate">{repo?.path || folder.project_dir}</span>
              </div>
            )}
            {mine.length === 0
              ? <div className="text-sm text-muted px-1">{i18nT('pages.projectSpaces.no_threads_in_folder')}</div>
              : <div className="rounded-lg border border-border divide-y divide-border">{mine.map(t => <ThreadRow key={t.key} slot={t} />)}</div>}
          </section>
        )
      })}
      <section className="space-y-2">
        <PanelSectionHeader label={i18nT('pages.projectSpaces.new_folder')} />
        <div className="flex gap-2 max-w-md">
          <Input
            value={folderDraft}
            maxLength={100}
            onChange={e => setFolderDraft(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && folderDraft.trim()) createFolder.mutate(folderDraft.trim()) }}
            placeholder={i18nT('pages.projectSpaces.folder_name_placeholder')}
            aria-label={i18nT('pages.projectSpaces.folder_name')}
          />
          <Btn onClick={() => createFolder.mutate(folderDraft.trim())} disabled={!folderDraft.trim()} busy={createFolder.isPending}>
            <FolderPlus className="lucide-inline" /> {i18nT('pages.projectSpaces.add_folder')}
          </Btn>
        </div>
        {/* No hand-off: the folder name typed above is unsaved. */}
        <ErrorNotice message={createFolder.isError ? errText(createFolder.error) : ''} testId="project-space-folder-error" />
      </section>
    </div>
  )
}
