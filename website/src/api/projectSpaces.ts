/**
 * Projects (`/api/project-spaces`): the person's structured spaces above threads.
 *
 * A project names the repositories its work happens in, owns one chat folder (its
 * threads are the sessions filed there), turns apps on for itself and works with a
 * set of Bots. The code says "project space" because `/projects` already belongs to
 * the Task Runner; every label the person reads says "Projects".
 *
 * Built on the blessed `apiTransport` rather than a segment of `api/client.ts`: the
 * routes are this feature's alone, and the transport still carries the session key
 * and the auth-recovery pipeline by construction.
 */
import { apiTransport } from './apiTransport'

/** One repository of a project: a directory with its own chat folder. */
export interface ProjectSpaceRepo {
  path: string
  name: string
  /** The chat folder threads in this repository are filed into. */
  folder_id: string
  /** Whether that folder still exists; a person may delete it in the sidebar. */
  folder_present?: boolean
}

export interface ProjectSpace {
  id: string
  name: string
  description: string
  /** The project's own chat folder; every thread under it belongs to the project. */
  folder_id: string
  folder_present?: boolean
  repos: ProjectSpaceRepo[]
  /** Names of the apps this project turns on; their widgets draw its overview. */
  apps: string[]
  /** Names of the Bots this project works with. */
  bots: string[]
  /** `<app>:<widget>` keys hidden from this project's overview. */
  hidden_widgets: string[]
  created_at: number
  updated_at: number
}

export interface ProjectSpaceCreate {
  name: string
  description?: string
  repos?: string[]
  apps?: string[]
  bots?: string[]
}

export type ProjectSpacePatch = Partial<Pick<ProjectSpace, 'name' | 'description' | 'apps' | 'bots' | 'hidden_widgets'>> & {
  /** Paths to keep: a subset of the stored repositories. */
  repos?: string[]
}

/** Prefix of every project query; a write invalidates it whole. */
export const PROJECT_SPACES_QUERY_KEY = ['project-spaces'] as const

export function projectSpaceQueryKey(id: string) {
  return [...PROJECT_SPACES_QUERY_KEY, id] as const
}

const BASE = '/api/project-spaces'

function one(id: string): string {
  return `${BASE}/${encodeURIComponent(id)}`
}

export const projectSpacesApi = {
  list: async (): Promise<ProjectSpace[]> => {
    const body = await apiTransport.j(await apiTransport.get(BASE)) as { projects?: unknown }
    return Array.isArray(body?.projects) ? body.projects as ProjectSpace[] : []
  },
  get: async (id: string): Promise<ProjectSpace> =>
    await apiTransport.j(await apiTransport.get(one(id))) as ProjectSpace,
  create: async (body: ProjectSpaceCreate): Promise<ProjectSpace> =>
    await apiTransport.j(await apiTransport.post(BASE, body)) as ProjectSpace,
  update: async (id: string, body: ProjectSpacePatch): Promise<ProjectSpace> =>
    await apiTransport.j(await apiTransport.patch(one(id), body)) as ProjectSpace,
  addRepo: async (id: string, path: string): Promise<ProjectSpace> =>
    await apiTransport.j(await apiTransport.post(`${one(id)}/repos`, { path })) as ProjectSpace,
  remove: async (id: string): Promise<void> => {
    await apiTransport.j(await apiTransport.del(one(id)))
  },
}
