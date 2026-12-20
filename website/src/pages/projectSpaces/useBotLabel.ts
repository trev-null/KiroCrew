/**
 * A Bot's name as the rest of the dashboard shows it: its display name when it
 * has one, the assistant's own name for the default Bot, else the Bot's name.
 * Reads the agent list the Bots page already caches.
 */
import { useQuery } from '@tanstack/react-query'
import { api } from '../../api/client'
import { crewDisplayName, type KiroCrewAgent } from '../../components/AgentSelector'

export function useBotLabel(enabled = true): (name: string) => string {
  const agents = useQuery({ queryKey: ['kirocrew-agents'], queryFn: () => api.kirocrewAgents(), enabled })
  const list: KiroCrewAgent[] = agents.data?.agents ?? []
  const byName = new Map(list.map(a => [a.name, crewDisplayName(a)] as const))
  return name => byName.get(name) ?? name
}
