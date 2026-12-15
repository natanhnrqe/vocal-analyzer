import { useCallback, useEffect, useState } from 'react'
import {
  createReferenceTake,
  deleteReferenceTake,
  getReferenceTake,
  listReferenceTakes,
} from '../../services/api/references.ts'
import type { VocalTakeDetail, VocalTakePass, VocalTakeSummary } from '../../types/take.ts'
import { errorMessage } from '../../utils/errors.ts'
import { addTakeSummary, removeTakeSummary } from './takeFormat.ts'

export type TakeListState = 'loading' | 'ready' | 'error'

export interface SaveTakeInput {
  name: string
  passes: VocalTakePass[]
  clientToken: string
  practiceStartSeconds?: number | null
  practiceEndSeconds?: number | null
}

/**
 * Histórico remoto de execuções. A lista traz apenas resumos; passagens e
 * amostras são buscadas sob demanda ao abrir ou comparar duas execuções.
 */
export function useTakeHistory(referenceId: string) {
  const [takes, setTakes] = useState<VocalTakeSummary[]>([])
  const [listError, setListError] = useState('')
  const [loadedKey, setLoadedKey] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [savedId, setSavedId] = useState<string | null>(null)
  const [openingId, setOpeningId] = useState<string | null>(null)
  const [openError, setOpenError] = useState('')
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState('')
  const [comparing, setComparing] = useState(false)
  const [comparisonError, setComparisonError] = useState('')
  const requestKey = `${referenceId}:${reloadKey}`
  const listState: TakeListState =
    loadedKey !== requestKey ? 'loading' : listError ? 'error' : 'ready'

  useEffect(() => {
    let active = true
    void listReferenceTakes(referenceId).then(
      (result) => {
        if (!active) return
        setTakes(result.items)
        setListError('')
        setLoadedKey(requestKey)
      },
      (failure: unknown) => {
        if (!active) return
        setTakes([])
        setListError(errorMessage(failure))
        setLoadedKey(requestKey)
      },
    )
    return () => {
      active = false
    }
  }, [referenceId, requestKey])

  const reload = useCallback(() => setReloadKey((key) => key + 1), [])

  const resetSaveStatus = useCallback(() => {
    setSavedId(null)
    setSaveError('')
  }, [])

  const save = useCallback(
    async (input: SaveTakeInput): Promise<VocalTakeDetail | null> => {
      setSaving(true)
      setSaveError('')
      try {
        const detail = await createReferenceTake(referenceId, {
          name: input.name.trim() || null,
          client_token: input.clientToken,
          practice_start_seconds: input.practiceStartSeconds ?? null,
          practice_end_seconds: input.practiceEndSeconds ?? null,
          passes: input.passes,
        })
        setTakes((current) => addTakeSummary(current, detail))
        setSavedId(detail.id)
        setListError('')
        return detail
      } catch (failure) {
        setSaveError(errorMessage(failure))
        return null
      } finally {
        setSaving(false)
      }
    },
    [referenceId],
  )

  const open = useCallback(
    async (takeId: string): Promise<VocalTakeDetail | null> => {
      setOpeningId(takeId)
      setOpenError('')
      try {
        return await getReferenceTake(referenceId, takeId)
      } catch (failure) {
        setOpenError(errorMessage(failure))
        return null
      } finally {
        setOpeningId(null)
      }
    },
    [referenceId],
  )

  const remove = useCallback(
    async (takeId: string): Promise<boolean> => {
      setDeletingId(takeId)
      setDeleteError('')
      try {
        await deleteReferenceTake(referenceId, takeId)
        setTakes((current) => removeTakeSummary(current, takeId))
        setSavedId((current) => (current === takeId ? null : current))
        setListError('')
        return true
      } catch (failure) {
        setDeleteError(errorMessage(failure))
        return false
      } finally {
        setDeletingId(null)
      }
    },
    [referenceId],
  )

  const compare = useCallback(
    async (pair: readonly [string, string]): Promise<[VocalTakeDetail, VocalTakeDetail] | null> => {
      setComparing(true)
      setComparisonError('')
      try {
        const [first, second] = await Promise.all([
          getReferenceTake(referenceId, pair[0]),
          getReferenceTake(referenceId, pair[1]),
        ])
        return [first, second]
      } catch (failure) {
        setComparisonError(errorMessage(failure))
        return null
      } finally {
        setComparing(false)
      }
    },
    [referenceId],
  )

  const clearComparisonError = useCallback(() => setComparisonError(''), [])

  return {
    takes,
    listState,
    listError,
    reload,
    saving,
    saveError,
    savedId,
    resetSaveStatus,
    save,
    openingId,
    openError,
    open,
    deletingId,
    deleteError,
    remove,
    comparing,
    comparisonError,
    clearComparisonError,
    compare,
  }
}
