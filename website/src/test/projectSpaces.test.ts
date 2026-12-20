import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InstalledApp } from '../components/appstore/types'
import type { ChatFolder, ChatSlot } from '../types'
import { folderSubtree, projectThreads } from '../pages/projectSpaces/projectThreads'
import { packWidgetSpans } from '../pages/projectSpaces/ProjectWidgetHost'
import {
  MAX_PROJECT_WIDGETS_PER_APP,
  projectWidgetsFor,
  resolveProjectWidgetApps,
} from '../pages/projectSpaces/projectWidgets'

function app(name: string, projectWidgets: unknown, extra: Partial<InstalledApp> = {}): InstalledApp {
  return { name, enabled: true, manifest: { name, contributes: { projectWidgets } }, ...extra } as unknown as InstalledApp
}

const card = { id: 'card', title: 'Card', entry: 'widgets/card.mjs', defaultEnabled: true }
const tab = { id: 'tab', title: 'Tab', entry: 'widgets/tab.mjs', placement: 'tab', size: 'full' }

describe('resolveProjectWidgetApps', () => {
  afterEach(() => vi.restoreAllMocks())

  it('reads valid widgets with their defaults, in app name order', () => {
    const out = resolveProjectWidgetApps([app('zeta', [tab]), app('alpha', [card])])
    expect(out.map(a => a.app.name)).toEqual(['alpha', 'zeta'])
    expect(out[0].widgets[0]).toMatchObject({ key: 'alpha:card', size: 'medium', placement: 'overview', defaultEnabled: true })
    expect(out[0].defaultEnabled).toBe(true)
    expect(out[1].widgets[0]).toMatchObject({ key: 'zeta:tab', size: 'full', placement: 'tab', defaultEnabled: false })
    expect(out[1].defaultEnabled).toBe(false)
  })

  it('skips disabled apps and bad declarations without throwing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const out = resolveProjectWidgetApps([
      app('off', [card], { enabled: false }),
      app('notarray', 'nope'),
      app('mixed', [card, { ...card }, { id: 'Bad Id', title: 't', entry: 'e.mjs' }, { id: 'nosize', title: 't', entry: 'e.mjs', size: 'huge' }, null]),
    ])
    expect(out.map(a => a.app.name)).toEqual(['mixed'])
    expect(out[0].widgets.map(w => w.widgetId)).toEqual(['card'])
    expect(warn).toHaveBeenCalled()
  })

  it('keeps only the first widgets past the cap', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const many = Array.from({ length: MAX_PROJECT_WIDGETS_PER_APP + 2 }, (_, i) => ({ ...card, id: `w${i}` }))
    expect(resolveProjectWidgetApps([app('many', many)])[0].widgets).toHaveLength(MAX_PROJECT_WIDGETS_PER_APP)
  })

  it('draws the widgets of enabled apps minus the hidden ones', () => {
    const apps = resolveProjectWidgetApps([app('a', [card, tab]), app('b', [card])])
    expect(projectWidgetsFor(apps, ['a'], ['a:tab']).map(w => w.key)).toEqual(['a:card'])
    expect(projectWidgetsFor(apps, ['a', 'b'], []).map(w => w.key)).toEqual(['a:card', 'a:tab', 'b:card'])
  })
})

describe('project threads', () => {
  const folders = [
    { id: 'root', parent_id: null },
    { id: 'child', parent_id: 'root' },
    { id: 'grandchild', parent_id: 'child' },
    { id: 'other', parent_id: null },
    // A hand-edited cycle must not hang the walk.
    { id: 'loop-a', parent_id: 'loop-b' },
    { id: 'loop-b', parent_id: 'loop-a' },
  ] as unknown as ChatFolder[]

  it('collects the folder and every descendant', () => {
    expect([...folderSubtree(folders, 'root')].sort()).toEqual(['child', 'grandchild', 'root'])
    expect([...folderSubtree(folders, 'loop-a')].sort()).toEqual(['loop-a', 'loop-b'])
    expect(folderSubtree(folders, '').size).toBe(0)
  })

  it('lists the threads filed in the subtree, newest first', () => {
    const slots = [
      { key: 'a', folder_id: 'root', last_ts: '2026-01-01T00:00:00Z' },
      { key: 'b', folder_id: 'grandchild', last_ts: '2026-03-01T00:00:00Z' },
      { key: 'c', folder_id: 'other', last_ts: '2026-04-01T00:00:00Z' },
      { key: 'd', folder_id: null, last_ts: '2026-05-01T00:00:00Z' },
      { key: 'e', folder_id: 'child', created: '2026-02-01T00:00:00Z' },
    ] as unknown as ChatSlot[]
    const keys = projectThreads(slots, folderSubtree(folders, 'root')).map(s => (s as unknown as { key: string }).key)
    expect(keys).toEqual(['b', 'e', 'a'])
  })
})

describe('packWidgetSpans', () => {
  it('widens the last widget of a row so no row leaves a gap', () => {
    expect(packWidgetSpans(['small', 'medium', 'small'])).toEqual([
      { md: 2, xl: 1 }, { md: 2, xl: 2 }, { md: 2, xl: 1 },
    ])
    expect(packWidgetSpans(['large', 'small', 'small'])).toEqual([
      { md: 2, xl: 3 }, { md: 1, xl: 1 }, { md: 1, xl: 4 },
    ])
  })

  it('keeps full rows as the sizes asked', () => {
    expect(packWidgetSpans(['small', 'small', 'medium'])).toEqual([
      { md: 1, xl: 1 }, { md: 1, xl: 1 }, { md: 2, xl: 2 },
    ])
  })
})
