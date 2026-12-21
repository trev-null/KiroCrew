/**
 * Settings > Embedding (owner only): the `dashboard.embedding` section that
 * lets a third-party console frame selected dashboard components, the host
 * keys its backend mints tokens with, and a "Try it" minter.
 *
 * Every field writes on its own: a switch when flipped, a typed field when it
 * loses focus. Every write goes through `PUT /api/embedding`, which validates and writes
 * `config.json` through the standard config path; the panel shows the
 * gateway's refusal as is. Spec: docs/system-specs/modules/embedding.md.
 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../api/client'
import type { EmbeddingConfig } from '../../api/client/embedding'
import { SettingsCard, SettingsField, SettingsInput, SettingsSection, SettingsToggle } from '../../components/settings'
import ErrorNotice from '../../components/ErrorNotice'
import StatusNotice from '../../components/StatusNotice'
import { Btn, Checkbox, FormSkeleton } from '../../components/ui'
import SegmentedControl from '../../components/SegmentedControl'
import { reportForError } from '../../utils/errorReport'
import { useViewerIsNotOwner } from '../../hooks/sharedCrew/useSharedCrew'
import { EMBED_CATALOG } from '../../embed/catalog'
import { i18nT } from '../../i18n/t'
import { fmtDuration } from '../../i18n/format'
import { embeddingKeys, ORIGIN_EXAMPLE, TTL_MAX_SECONDS, TTL_MIN_SECONDS, originListProblem, originProblemText, parseOriginList, ttlInRange } from './embeddingModel'
import { EmbeddingHosts } from './EmbeddingHosts'
import { EmbeddingTryIt } from './EmbeddingTryIt'

/**
 * The allowed-origins editor: one origin per line, written when the field loses
 * focus, as every other field on this page is. A list with a problem is kept as
 * a draft under its warning and never written.
 */
function OriginsEditor({ saved, onSave }: { saved: string[]; onSave: (origins: string[]) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const text = draft ?? saved.join('\n')
  const parsed = parseOriginList(text)
  const problem = originListProblem(parsed)
  const problemId = 'embedding-origins-problem'
  return (
    <SettingsInput
      label={i18nT('pages.settings.embedding.origins_label')}
      description={i18nT('pages.settings.embedding.origins_description')}
      value={text}
      onChange={setDraft}
      onBlur={() => {
        if (draft === null || problem) return
        if (parsed.join('\n') !== saved.join('\n')) onSave(parsed)
        setDraft(null)
      }}
      multiline
      placeholder={ORIGIN_EXAMPLE}
      configKey="dashboard.embedding.allowed_origins"
      invalidMessageId={problem ? problemId : undefined}
      after={problem ? <StatusNotice tone="warn" testId={problemId} message={originProblemText(problem)} className="mt-2" /> : undefined}
    />
  )
}

type ComponentsMode = 'all' | 'some'

/**
 * The components a token may name. The gateway reads an empty list as every
 * component, so "All components" is said as a choice of its own, and a chosen
 * list never empties into it: the last ticked component stays ticked.
 */
function ComponentsEditor({ value, onChange, disabled }: { value: string[]; onChange: (next: string[]) => void; disabled: boolean }) {
  const [picking, setPicking] = useState(false)
  const mode: ComponentsMode = value.length > 0 || picking ? 'some' : 'all'
  const pickMode = (next: ComponentsMode) => {
    setPicking(next === 'some')
    if (next === 'all' && value.length > 0) onChange([])
  }
  return (
    <SettingsField
      label={i18nT('pages.settings.embedding.components_label')}
      description={i18nT('pages.settings.embedding.components_description')}
      configKey="dashboard.embedding.components"
    >
      <div className="flex flex-col gap-2">
        <div className="flex">
          <SegmentedControl<ComponentsMode>
            layoutId="embedding-components-mode"
            collapse={false}
            value={mode}
            onChange={pickMode}
            ariaLabel={i18nT('pages.settings.embedding.components_label')}
            segments={[
              { key: 'all', label: i18nT('pages.settings.embedding.components_all') },
              { key: 'some', label: i18nT('pages.settings.embedding.components_some') },
            ]}
          />
        </div>
        {mode === 'some' && (
          <>
            <div className="flex flex-wrap gap-x-4 gap-y-2" role="group" aria-label={i18nT('pages.settings.embedding.components_some')}>
              {EMBED_CATALOG.map(entry => {
                const ticked = value.includes(entry.id)
                return (
                  <label key={entry.id} className="inline-flex items-center gap-1.5 text-[13px] text-text">
                    <Checkbox
                      checked={ticked}
                      disabled={disabled || (ticked && value.length === 1)}
                      onChange={e => onChange(e.target.checked ? [...value, entry.id] : value.filter(id => id !== entry.id))}
                    />
                    {i18nT(entry.labelKey)}
                  </label>
                )
              })}
            </div>
            {value.length === 0 && (
              <p className="m-0 text-[12px] text-muted" data-testid="embedding-components-pick">{i18nT('pages.settings.embedding.components_pick')}</p>
            )}
          </>
        )}
      </div>
    </SettingsField>
  )
}

/** Token lifetime, typed in minutes and saved in seconds on blur when in range. */
function TtlEditor({ saved, onSave, disabled }: { saved: number; onSave: (ttl: number) => void; disabled: boolean }) {
  const [draft, setDraft] = useState<string | null>(null)
  const text = draft ?? String(saved / 60)
  const seconds = Math.round(Number(text) * 60)
  const valid = text.trim() !== '' && ttlInRange(seconds)
  const problemId = 'embedding-ttl-problem'
  const range = { min: minutesText(TTL_MIN_SECONDS), max: minutesText(TTL_MAX_SECONDS) }
  return (
    <SettingsInput
      label={i18nT('pages.settings.embedding.ttl_label')}
      description={i18nT('pages.settings.embedding.ttl_description', range)}
      type="number"
      min={TTL_MIN_SECONDS / 60}
      max={TTL_MAX_SECONDS / 60}
      step={1}
      value={text}
      disabled={disabled}
      onChange={setDraft}
      onBlur={() => {
        if (draft === null) return
        if (valid && seconds !== saved) onSave(seconds)
        if (valid) setDraft(null)
      }}
      configKey="dashboard.embedding.token_ttl_seconds"
      invalidMessageId={valid ? undefined : problemId}
      after={valid
        ? <p className="m-0 mt-1 text-[12px] text-muted" data-testid="embedding-ttl-readable">{minutesText(seconds)}</p>
        : <StatusNotice tone="warn" testId={problemId} message={i18nT('pages.settings.embedding.ttl_invalid', range)} />}
    />
  )
}

/** A lifetime in seconds as hours and minutes (`1 hr, 30 min`). */
function minutesText(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours && rest) return fmtDuration([[hours, 'hour'], [rest, 'minute']])
  return hours ? fmtDuration([[hours, 'hour']]) : fmtDuration([[rest, 'minute']])
}

export function EmbeddingPanel() {
  const owner = useViewerIsNotOwner()
  const queryClient = useQueryClient()
  const config = useQuery({ queryKey: embeddingKeys.config, queryFn: () => api.embeddingConfig(), enabled: owner.owner })
  const save = useMutation({
    mutationFn: (patch: Partial<EmbeddingConfig>) => api.updateEmbeddingConfig(patch),
    onSuccess: next => queryClient.setQueryData(embeddingKeys.config, next),
  })

  if (owner.notOwner) {
    return <StatusNotice tone="info" testId="embedding-owner-only" message={i18nT('pages.settings.embedding.owner_only')} />
  }
  if (owner.failed) {
    return (
      <ErrorNotice
        testId="embedding-owner-check-failed"
        message={i18nT('pages.settings.embedding.load_failed')}
        report={reportForError(owner.error)}
        actions={<Btn onClick={() => void owner.retry()}>{i18nT('pages.settings.embedding.retry')}</Btn>}
        askAgent
      />
    )
  }
  if (config.isPending) return <FormSkeleton rows={['toggle', 'field', 'field', 'field', 'toggle']} />
  if (config.isError) {
    return (
      <ErrorNotice
        testId="embedding-load-failed"
        message={i18nT('pages.settings.embedding.load_failed')}
        report={reportForError(config.error)}
        actions={<Btn onClick={() => void config.refetch()}>{i18nT('pages.settings.embedding.retry')}</Btn>}
        askAgent
      />
    )
  }
  const cfg = config.data
  const write = (patch: Partial<EmbeddingConfig>) => save.mutate(patch)
  const off = !cfg.enabled

  return (
    <div data-testid="embedding-panel">
      <SettingsSection title={i18nT('pages.settings.embedding.section_access')} description={i18nT('pages.settings.embedding.section_access_description')}>
        <SettingsCard>
          <SettingsToggle
            label={i18nT('pages.settings.embedding.enabled_label')}
            description={i18nT('pages.settings.embedding.enabled_description')}
            checked={cfg.enabled}
            busy={save.isPending}
            onChange={enabled => write({ enabled })}
            configKey="dashboard.embedding.enabled"
          />
          <OriginsEditor saved={cfg.allowed_origins} onSave={allowed_origins => write({ allowed_origins })} />
          <ComponentsEditor value={cfg.components} disabled={save.isPending} onChange={components => write({ components })} />
          <TtlEditor saved={cfg.token_ttl_seconds} disabled={save.isPending} onSave={token_ttl_seconds => write({ token_ttl_seconds })} />
          <SettingsToggle
            label={i18nT('pages.settings.embedding.theme_overrides_label')}
            description={i18nT('pages.settings.embedding.theme_overrides_description')}
            checked={cfg.allow_theme_overrides}
            busy={save.isPending}
            onChange={allow_theme_overrides => write({ allow_theme_overrides })}
            configKey="dashboard.embedding.allow_theme_overrides"
          />
        </SettingsCard>
        {save.isError && (
          <ErrorNotice
            testId="embedding-save-failed"
            message={i18nT('pages.settings.embedding.save_failed')}
            report={reportForError(save.error)}
            onDismiss={() => save.reset()}
            askAgent
          />
        )}
      </SettingsSection>
      <EmbeddingHosts allowedOrigins={cfg.allowed_origins} />
      <EmbeddingTryIt config={cfg} disabledReason={off ? i18nT('pages.settings.embedding.try_disabled') : null} />
    </div>
  )
}
