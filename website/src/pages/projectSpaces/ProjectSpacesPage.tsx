/**
 * Projects: the list at `/project-spaces` and one project at `/project-spaces/:id`.
 *
 * A project is a structured space above the person's threads: it names the
 * repositories the work happens in, owns a chat folder its threads are filed in,
 * turns apps on (their widgets draw its overview) and works with a set of Bots.
 * Threads stay ordinary sessions, so everything the chat does still works there.
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Route, Routes, useNavigate } from 'react-router-dom'
import { FolderGit2, LayoutDashboard, Plus, Puzzle, Bot } from 'lucide-react'
import { EmptyState, PageHeader, SendBtn, Skeleton } from '../../components/ui'
import Clickable from '../../components/Clickable'
import ErrorNotice from '../../components/ErrorNotice'
import { i18nT } from '../../i18n/t'
import { fmtRelative } from '../../i18n/format'
import { useAppSelector } from '../../store'
import { api } from '../../api/client'
import type { ChatFolder } from '../../types'
import { PROJECT_SPACES_QUERY_KEY, projectSpacesApi, type ProjectSpace } from '../../api/projectSpaces'
import ProjectSpaceCreateDialog from './ProjectSpaceCreateDialog'
import ProjectSpaceDetail from './ProjectSpaceDetail'
import { folderSubtree } from './projectThreads'
import { projectSpacePath } from './projectSpaceRoutes'

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

function ProjectCard({ project, threadCount }: { project: ProjectSpace; threadCount: number }) {
  const navigate = useNavigate()
  return (
    <Clickable
      onClick={() => navigate(projectSpacePath(project.id))}
      className="text-left rounded-lg border border-border bg-bg-elevated p-4 hover:border-border-strong transition-colors flex flex-col gap-3 min-h-[150px]"
      data-testid={`project-space-card-${project.id}`}
    >
      <div className="flex items-start gap-2.5">
        <span className="rounded-md bg-accent/15 text-accent p-2 shrink-0"><LayoutDashboard size={18} /></span>
        <div className="min-w-0">
          <div className="font-semibold text-text-strong truncate">{project.name}</div>
          {project.description && <div className="text-sm text-muted line-clamp-2">{project.description}</div>}
        </div>
      </div>
      <div className="mt-auto flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted">
        <span className="flex items-center gap-1"><FolderGit2 className="lucide-inline" />{i18nT('pages.projectSpaces.repo_count', { n: project.repos.length })}</span>
        <span className="flex items-center gap-1"><Puzzle className="lucide-inline" />{i18nT('pages.projectSpaces.app_count', { n: project.apps.length })}</span>
        <span className="flex items-center gap-1"><Bot className="lucide-inline" />{i18nT('pages.projectSpaces.bot_count', { n: project.bots.length })}</span>
        <span>{i18nT('pages.projectSpaces.thread_count', { n: threadCount })}</span>
        {project.updated_at > 0 && <span>{i18nT('pages.projectSpaces.updated', { when: fmtRelative(project.updated_at * 1000) })}</span>}
      </div>
    </Clickable>
  )
}

function ProjectSpaceList() {
  const navigate = useNavigate()
  const [creating, setCreating] = useState(false)
  const projects = useQuery({ queryKey: PROJECT_SPACES_QUERY_KEY, queryFn: projectSpacesApi.list })
  const folders = useQuery<ChatFolder[]>({ queryKey: ['chat-folders'], queryFn: () => api.chatFolders() })
  const slots = useAppSelector(s => s.dashboard.slots)
  const rows = projects.data ?? []
  const threadCount = (project: ProjectSpace) => {
    const tree = folderSubtree(Array.isArray(folders.data) ? folders.data : [], project.folder_id)
    return slots.filter(s => s.folder_id && tree.has(s.folder_id)).length
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col" data-testid="project-spaces-page">
      <PageHeader
        title={i18nT('pages.projectSpaces.projects')}
        subtitle={i18nT('pages.projectSpaces.projects_subtitle')}
        actions={<SendBtn onClick={() => setCreating(true)}><Plus className="lucide-inline" /> {i18nT('pages.projectSpaces.new_project')}</SendBtn>}
      />
      <div className="flex-1 overflow-y-auto px-4 md:px-6 pb-8 min-h-0">
        <ErrorNotice message={projects.isError ? errText(projects.error) : ''} askAgent testId="project-spaces-load-error" />
        {projects.isPending && (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2].map(i => <Skeleton key={i} className="h-[150px] rounded-lg" />)}
          </div>
        )}
        {!projects.isPending && !projects.isError && rows.length === 0 && (
          <EmptyState
            icon={<LayoutDashboard size={28} />}
            title={i18nT('pages.projectSpaces.empty_title')}
            subtitle={i18nT('pages.projectSpaces.empty_subtitle')}
            action={<SendBtn onClick={() => setCreating(true)}><Plus className="lucide-inline" /> {i18nT('pages.projectSpaces.new_project')}</SendBtn>}
            testId="project-spaces-empty"
          />
        )}
        {rows.length > 0 && (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {rows.map(p => <ProjectCard key={p.id} project={p} threadCount={threadCount(p)} />)}
          </div>
        )}
      </div>
      <ProjectSpaceCreateDialog open={creating} onClose={() => setCreating(false)} onCreated={p => { setCreating(false); navigate(projectSpacePath(p.id)) }} />
    </div>
  )
}

export default function ProjectSpacesPage() {
  return (
    <Routes>
      <Route index element={<ProjectSpaceList />} />
      <Route path=":id/:tab?" element={<ProjectSpaceDetail />} />
    </Routes>
  )
}
