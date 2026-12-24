/**
 * The Bots a project works with. A project picks from the person's Bots; a new Bot
 * is made on the Bots page, prefilled with a goal naming this project, and then
 * added here. A Bot removed from the roster stays listed as gone, so its name is
 * not silently lost from the project.
 */
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Bot, Plus } from 'lucide-react'
import { Btn, PanelSectionHeader, Toggle } from '../../components/ui'
import ErrorNotice from '../../components/ErrorNotice'
import { i18nT } from '../../i18n/t'
import { membersRosterQuery } from '../../api/membersQuery'
import type { ProjectSpace } from '../../api/projectSpaces'
import { errText, useProjectUpdate } from './useProjectUpdate'
import { useBotLabel } from './useBotLabel'

export default function ProjectBotsTab({ project }: { project: ProjectSpace }) {
  const navigate = useNavigate()
  const roster = useQuery(membersRosterQuery)
  const botLabel = useBotLabel()
  const update = useProjectUpdate(project.id)
  const rows = roster.data ?? []
  const on = new Set(project.bots)
  const gone = roster.isSuccess ? project.bots.filter(name => !rows.some(r => r.name === name)) : []

  const setBot = (name: string, enabled: boolean) => {
    update.mutate({ bots: enabled ? [...project.bots, name] : project.bots.filter(n => n !== name) })
  }
  const createBot = () => {
    const goal = i18nT('pages.projectSpaces.bot_goal_prefill', { name: project.name })
    navigate(`/members?create=1&goal=${encodeURIComponent(goal)}`)
  }

  return (
    <div className="space-y-4 pt-4" data-testid="project-space-bots">
      <PanelSectionHeader
        label={i18nT('pages.projectSpaces.bots')}
        count={project.bots.length}
        trailing={<Btn onClick={createBot}><Plus className="lucide-inline" /> {i18nT('pages.projectSpaces.create_bot')}</Btn>}
      />
      <p className="text-sm text-muted">{i18nT('pages.projectSpaces.bots_hint')}</p>
      <ErrorNotice message={roster.isError ? errText(roster.error) : ''} askAgent testId="project-space-roster-error" />
      <ErrorNotice message={update.isError ? errText(update.error) : ''} onDismiss={() => update.reset()} askAgent testId="project-space-bots-error" />
      {rows.length === 0 && roster.isSuccess
        ? <div className="text-sm text-muted">{i18nT('pages.projectSpaces.no_bots_yet')}</div>
        : (
          <ul className="rounded-lg border border-border divide-y divide-border">
            {rows.map(row => (
              <li key={row.slug} className="flex items-center gap-3 px-3 py-2.5">
                <Bot size={16} className={row.running ? 'text-accent' : 'text-muted'} />
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-text truncate">{botLabel(row.name)}</div>
                  {row.last_message && <div className="text-[12px] text-muted truncate">{row.last_message}</div>}
                </div>
                {on.has(row.name) && (
                  <Btn onClick={() => navigate(`/members?member=${encodeURIComponent(row.name)}`)}>{i18nT('pages.projectSpaces.open_bot')}</Btn>
                )}
                <Toggle
                  checked={on.has(row.name)}
                  onChange={v => setBot(row.name, v)}
                  busy={update.isPending}
                  label={i18nT('pages.projectSpaces.add_bot_to_project', { name: botLabel(row.name) })}
                />
              </li>
            ))}
          </ul>
        )}
      {gone.length > 0 && (
        <div className="space-y-1">
          <p className="text-[12px] text-muted">{i18nT('pages.projectSpaces.bots_gone', { names: gone.join(', ') })}</p>
          <Btn onClick={() => update.mutate({ bots: project.bots.filter(n => !gone.includes(n)) })}>{i18nT('pages.projectSpaces.remove_gone_bots')}</Btn>
        </div>
      )}
    </div>
  )
}
