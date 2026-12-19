/** The project pages' addresses. `/projects` is the Task Runner's, so projects
 *  live under `/project-spaces`. */
export const PROJECT_SPACES_ROUTE = '/project-spaces'

export function projectSpacePath(id: string, tab?: string): string {
  return `${PROJECT_SPACES_ROUTE}/${encodeURIComponent(id)}${tab ? `/${encodeURIComponent(tab)}` : ''}`
}
