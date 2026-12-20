/**
 * The Crews page's dialogs on the dashboard's `Modal`: create a Crew, rename
 * one, choose whose Kiro key it runs with, and move one off removed hosting.
 */
import { useEffect, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import Modal from '../../components/Modal'
import ErrorNotice from '../../components/ErrorNotice'
import StatusNotice from '../../components/StatusNotice'
import SimpleSelect from '../../components/SimpleSelect'
import { Btn, FormSkeleton, Input } from '../../components/ui'
import { SettingsField } from '../../components/settings'
import { i18nT } from '../../i18n/t'
import { fmtList } from '../../i18n/format'
import { acpBackendName } from '../../api/acpBackend'
import { portalApi } from '../api'
import { QK, errorText } from '../queries'
import type { Crew, RunAsChoice, RunAsChoices } from '../types'

/** The agent harnesses a choice signs in, named as the dashboard names them; `''` for none. */
export function harnessNames(choice: RunAsChoice | undefined): string {
  const ids = choice?.harnesses ?? []
  return ids.length ? fmtList(ids.map(id => acpBackendName({ id }))) : ''
}

/** The run-as choices, as SimpleSelect's parallel arrays. A service account's
 *  subline says which harnesses its keys sign in, after its description. */
function runAsOptions(runAs: RunAsChoices | undefined) {
  const choices: RunAsChoice[] = runAs?.choices ?? []
  return {
    choices,
    values: choices.map(c => c.value),
    labels: choices.map(c => (
      c.mode === 'person' ? i18nT('privateCrews.runAs.person_key')
        : c.mode === 'owner' ? i18nT('privateCrews.runAs.owner_key') : c.name
    )),
    sublines: choices.map(c => {
      const names = harnessNames(c)
      const harnesses = names ? i18nT('privateCrews.runAs.harnesses', { names }) : ''
      return [c.description, harnesses].filter(Boolean).join(' · ') || undefined
    }),
  }
}

/** Which harnesses the selected service account runs with no sign-in, or nothing. */
function HarnessesNotice({ choice }: { choice: RunAsChoice | undefined }) {
  const names = harnessNames(choice)
  if (!choice || choice.mode !== 'service' || !names) return null
  return (
    <StatusNotice
      tone="info"
      testId="run-as-harnesses"
      message={i18nT('privateCrews.runAs.harnesses_notice', { account: choice.name, names })}
    />
  )
}

/** Whose key the work in a Crew on *choice* counts toward: each person's own, or the one it runs as. */
function UsageNotice({ choice }: { choice: RunAsChoice | undefined }) {
  const message = choice?.mode === 'person'
    ? i18nT('privateCrews.runAs.person_usage')
    : i18nT('privateCrews.runAs.team_usage')
  return <StatusNotice tone="info" message={message} />
}

export function CreateCrewDialog({ open, onClose, onCreated }: {
  open: boolean
  onClose: () => void
  onCreated: (crew: Crew) => void
}) {
  const profiles = useQuery({ queryKey: QK.profiles, queryFn: portalApi.profiles, enabled: open })
  const runAs = useQuery({ queryKey: QK.runAs, queryFn: portalApi.runAsChoices, enabled: open })
  const [name, setName] = useState('')
  const [profile, setProfile] = useState('')
  const [runAsValue, setRunAsValue] = useState('')
  const [folder, setFolder] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const options = runAsOptions(runAs.data)

  useEffect(() => {
    if (open) { setName(''); setFolder(''); setError('') }
  }, [open])
  useEffect(() => { setRunAsValue(runAs.data?.default ?? '') }, [runAs.data])
  useEffect(() => { if (profiles.data) setProfile(p => p || profiles.data.defaultProfile) }, [profiles.data])

  const chosenMode = runAs.data?.choices.find(c => c.value === runAsValue)?.mode
  const keyMissing = runAs.data && !runAs.data.kiro_key.set
  const ownerKeyMissing = keyMissing && chosenMode === 'owner'
  const personKeyMissing = keyMissing && chosenMode === 'person'

  const submit = async (e?: FormEvent) => {
    e?.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    setError('')
    try {
      const crew = await portalApi.createCrew({ name: name.trim(), profile_id: profile || undefined, run_as: runAsValue || undefined, folder: folder.trim() || undefined })
      onCreated(crew)
    } catch (err) {
      setError(errorText(err, i18nT('privateCrews.create.failed')))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={i18nT('privateCrews.create.title')}
      maxWidth={520}
      guardAccidentalDismiss={name.trim() !== '' || folder.trim() !== ''}
      footer={(
        <>
          <Btn onClick={onClose}>{i18nT('privateCrews.common.cancel')}</Btn>
          <Btn primary busy={busy} disabled={busy || !name.trim()} onClick={() => { void submit() }} data-testid="create-crew-submit">
            {i18nT('privateCrews.create.submit')}
          </Btn>
        </>
      )}
    >
      <form className="flex flex-col gap-3" onSubmit={e => { void submit(e) }} data-testid="create-crew">
        {/* No hand-off: the dialog holds the Crew the person is still filling in. */}
        <ErrorNotice message={error} noHandoffReason="unsaved create-crew form" />
        <SettingsField label={i18nT('privateCrews.create.name')} description={i18nT('privateCrews.create.private_until_shared')} controlId="pcs-crew-name">
          <Input id="pcs-crew-name" value={name} onChange={e => setName(e.target.value)} placeholder={i18nT('privateCrews.create.name_placeholder')} autoFocus maxLength={80} />
        </SettingsField>
        <SettingsField label={i18nT('privateCrews.create.folder')} hint={i18nT('privateCrews.create.folder_hint')} controlId="pcs-crew-folder">
          <Input id="pcs-crew-folder" value={folder} onChange={e => setFolder(e.target.value)} placeholder={i18nT('privateCrews.create.folder_placeholder')} maxLength={63} data-testid="create-crew-folder" />
        </SettingsField>
        {profiles.isPending || runAs.isPending ? <FormSkeleton rows={['field', 'field']} /> : (
          <>
            {(profiles.data?.profiles.length ?? 0) > 1 && (
              <SettingsField label={i18nT('privateCrews.create.sandbox')} description={i18nT('privateCrews.create.sandbox_hint')}>
                <SimpleSelect
                  aria-label={i18nT('privateCrews.create.sandbox')}
                  options={profiles.data!.profiles.map(p => p.id)}
                  optionLabels={profiles.data!.profiles.map(p => p.name || p.id)}
                  optionSublines={profiles.data!.profiles.map(p => p.backend)}
                  value={profile}
                  onChange={setProfile}
                />
              </SettingsField>
            )}
            {options.values.length > 1 && (
              <SettingsField label={i18nT('privateCrews.runAs.label')} description={i18nT('privateCrews.runAs.hint')}>
                <SimpleSelect
                  aria-label={i18nT('privateCrews.runAs.label')}
                  options={options.values}
                  optionLabels={options.labels}
                  optionSublines={options.sublines}
                  value={runAsValue}
                  onChange={setRunAsValue}
                />
              </SettingsField>
            )}
            {ownerKeyMissing && <StatusNotice message={i18nT('privateCrews.runAs.no_key_yet')} />}
            {personKeyMissing && <StatusNotice message={i18nT('privateCrews.runAs.person_no_key_yet')} />}
            <HarnessesNotice choice={options.choices.find(c => c.value === runAsValue)} />
            <UsageNotice choice={options.choices.find(c => c.value === runAsValue)} />
          </>
        )}
      </form>
    </Modal>
  )
}

export function RenameCrewDialog({ crew, onClose, onSaved }: { crew: Crew | null; onClose: () => void; onSaved: (crew: Crew) => void }) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (crew) { setName(crew.name); setError('') } }, [crew])
  const submit = async (e?: FormEvent) => {
    e?.preventDefault()
    if (!crew || !name.trim()) return
    setBusy(true)
    try {
      onSaved(await portalApi.renameCrew(crew.id, name.trim()))
    } catch (err) {
      setError(errorText(err, i18nT('privateCrews.rename.failed')))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open={!!crew}
      onClose={onClose}
      title={i18nT('privateCrews.rename.title')}
      maxWidth={440}
      footer={(
        <>
          <Btn onClick={onClose}>{i18nT('privateCrews.common.cancel')}</Btn>
          <Btn primary busy={busy} disabled={busy || !name.trim() || name.trim() === crew?.name} onClick={() => { void submit() }}>{i18nT('privateCrews.common.save')}</Btn>
        </>
      )}
    >
      <form onSubmit={e => { void submit(e) }} className="flex flex-col gap-3">
        {/* No hand-off: the dialog holds the name being typed. */}
        <ErrorNotice message={error} noHandoffReason="unsaved rename" />
        <Input aria-label={i18nT('privateCrews.create.name')} value={name} onChange={e => setName(e.target.value)} autoFocus maxLength={80} />
      </form>
    </Modal>
  )
}

export function RunAsDialog({ crew, onClose, onSaved }: {
  crew: Crew | null
  onClose: () => void
  onSaved: (crew: Crew, restartNeeded: boolean) => void
}) {
  const runAs = useQuery({ queryKey: QK.runAs, queryFn: portalApi.runAsChoices, enabled: !!crew })
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (crew) { setValue(crew.run_as); setError('') } }, [crew])
  const options = runAsOptions(crew ? runAs.data : undefined)
  const submit = async () => {
    if (!crew) return
    setBusy(true)
    try {
      const { crew: saved, restartNeeded } = await portalApi.setCrewRunAs(crew.id, value)
      onSaved(saved, restartNeeded)
    } catch (err) {
      setError(errorText(err, i18nT('privateCrews.runAs.failed')))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open={!!crew}
      onClose={onClose}
      title={i18nT('privateCrews.runAs.title', { name: crew?.name ?? '' })}
      maxWidth={480}
      footer={(
        <>
          <Btn onClick={onClose}>{i18nT('privateCrews.common.cancel')}</Btn>
          <Btn primary busy={busy} disabled={busy || !value || value === crew?.run_as} onClick={() => { void submit() }}>{i18nT('privateCrews.common.save')}</Btn>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        {/* No hand-off: the dialog holds an unsaved choice. */}
        <ErrorNotice message={error} noHandoffReason="unsaved run-as choice" />
        <p className="text-[13px] text-muted">{i18nT('privateCrews.runAs.hint')}</p>
        {runAs.isPending ? <FormSkeleton rows={['field']} /> : (
          <SimpleSelect
            aria-label={i18nT('privateCrews.runAs.label')}
            options={options.values}
            optionLabels={options.labels}
            optionSublines={options.sublines}
            value={value}
            onChange={setValue}
          />
        )}
        <HarnessesNotice choice={options.choices.find(c => c.value === value)} />
        {value === 'person' && <UsageNotice choice={options.choices.find(c => c.value === value)} />}
        {crew && crew.state !== 'stopped' && <StatusNotice tone="info" message={i18nT('privateCrews.runAs.restart_note')} />}
      </div>
    </Modal>
  )
}

/** Move a Crew whose profile is on removed hosting (or gone) onto a runner profile. */
export function MoveCrewDialog({ crew, onClose, onSaved }: { crew: Crew | null; onClose: () => void; onSaved: (crew: Crew) => void }) {
  const profiles = useQuery({ queryKey: QK.profiles, queryFn: portalApi.profiles, enabled: !!crew })
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const list = profiles.data?.profiles ?? []
  useEffect(() => { if (crew) { setError(''); setValue('') } }, [crew])
  const chosen = value || profiles.data?.defaultProfile || list[0]?.id || ''
  const submit = async () => {
    if (!crew || !chosen) return
    setBusy(true)
    try {
      onSaved(await portalApi.moveCrew(crew.id, chosen))
    } catch (err) {
      setError(errorText(err, i18nT('privateCrews.move.failed')))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open={!!crew}
      onClose={onClose}
      title={i18nT('privateCrews.move.title', { name: crew?.name ?? '' })}
      maxWidth={480}
      footer={(
        <>
          <Btn onClick={onClose}>{i18nT('privateCrews.common.cancel')}</Btn>
          <Btn primary busy={busy} disabled={busy || !chosen} onClick={() => { void submit() }} data-testid="move-apply">{i18nT('privateCrews.move.apply')}</Btn>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        {/* No hand-off: the dialog holds an unsaved choice. */}
        <ErrorNotice message={error} noHandoffReason="unsaved profile choice" />
        {profiles.isPending ? <FormSkeleton rows={['field']} /> : list.length === 0 ? (
          <StatusNotice tone="warn" message={i18nT('privateCrews.crews.no_profiles')} />
        ) : (
          <SimpleSelect
            aria-label={i18nT('privateCrews.move.label')}
            options={list.map(p => p.id)}
            optionLabels={list.map(p => p.name || p.id)}
            value={chosen}
            onChange={setValue}
          />
        )}
        <StatusNotice tone="warn" message={i18nT('privateCrews.move.fresh_note')} />
      </div>
    </Modal>
  )
}
