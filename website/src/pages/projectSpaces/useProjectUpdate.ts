/** One project write, with the list and the project's own query refreshed after it. */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  PROJECT_SPACES_QUERY_KEY,
  projectSpaceQueryKey,
  projectSpacesApi,
  type ProjectSpace,
  type ProjectSpacePatch,
} from '../../api/projectSpaces'

export function useProjectUpdate(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (patch: ProjectSpacePatch) => projectSpacesApi.update(id, patch),
    onSuccess: (saved: ProjectSpace) => {
      queryClient.setQueryData(projectSpaceQueryKey(id), saved)
      void queryClient.invalidateQueries({ queryKey: PROJECT_SPACES_QUERY_KEY })
    },
  })
}

export const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))
