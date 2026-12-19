/**
 * Start a thread in a project: an ordinary chat created straight into one of the
 * project's folders, so it opens in that folder's repository, and then opened.
 */
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAppDispatch } from '../../store'
import { createSlot } from '../../store/chatSlice'
import { i18nT } from '../../i18n/t'

export function useNewProjectThread(): {
  start: (folderId: string, prefill?: string) => void
  pending: boolean
  error: string
  clearError: () => void
} {
  const dispatch = useAppDispatch()
  const navigate = useNavigate()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const start = (folderId: string, prefill?: string) => {
    if (pending) return
    setPending(true)
    setError('')
    dispatch(createSlot({ folder_id: folderId, startModeDefault: true, ...(prefill ? { prefill } : {}) }))
      .unwrap()
      .then(() => navigate('/chat'))
      .catch((e: unknown) => {
        const detail = e instanceof Error ? e.message : typeof e === 'string' ? e : ''
        setError(detail || i18nT('pages.projectSpaces.new_thread_failed'))
      })
      .finally(() => setPending(false))
  }
  return { start, pending, error, clearError: () => setError('') }
}
