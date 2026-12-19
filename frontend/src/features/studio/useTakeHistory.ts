import { useCallback, useEffect, useRef, useState } from 'react'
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
  const currentReference = useRef<string | null>(referenceId)
  const mounted = useRef(true)
  const previousReference = useRef(referenceId)
  const saveOperation = useRef(0)
  const openOperation = useRef(0)
  const deleteOperation = useRef(0)
  const compareOperation = useRef(0)
  const requestKey = `${referenceId}:${reloadKey}`
  const listState: TakeListState =
    loadedKey !== requestKey ? 'loading' : listError ? 'error' : 'ready'

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    currentReference.current = referenceId
    if (previousReference.current === referenceId) return
    previousReference.current = referenceId
    saveOperation.current++
    openOperation.current++
    deleteOperation.current++
    compareOperation.current++
    setTakes([])
    setListError('')
    setLoadedKey('')
    setSaving(false)
    setSaveError('')
    setSavedId(null)
    setOpeningId(null)
    setOpenError('')
    setDeletingId(null)
    setDeleteError('')
    setComparing(false)
    setComparisonError('')
  }, [referenceId])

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

  const reportOpenError = useCallback((message: string) => setOpenError(message), [])

  const save = useCallback(
    async (input: SaveTakeInput): Promise<VocalTakeDetail | null> => {
      const reference = referenceId
      const operation = ++saveOperation.current
      const active = () =>
        mounted.current &&
        currentReference.current === reference &&
        saveOperation.current === operation
      if (currentReference.current !== reference) return null
      setSaving(true)
      setSaveError('')
      try {
        const detail = await createReferenceTake(reference, {
          name: input.name.trim() || null,
          client_token: input.clientToken,
          practice_start_seconds: input.practiceStartSeconds ?? null,
          practice_end_seconds: input.practiceEndSeconds ?? null,
          passes: input.passes,
        })
        if (!active()) return null
        setTakes((current) => addTakeSummary(current, detail))
        setSavedId(detail.id)
        setListError('')
        return detail
      } catch (failure) {
        if (active()) setSaveError(errorMessage(failure))
        return null
      } finally {
        if (active()) setSaving(false)
      }
    },
    [referenceId],
  )

  const open = useCallback(
    async (takeId: string): Promise<VocalTakeDetail | null> => {
      const reference = referenceId
      if (!mounted.current || currentReference.current !== reference) return null
      const operation = ++openOperation.current
      const active = () =>
        mounted.current &&
        currentReference.current === reference &&
        openOperation.current === operation
      setOpeningId(takeId)
      setOpenError('')
      try {
        const detail = await getReferenceTake(reference, takeId)
        return active() ? detail : null
      } catch (failure) {
        if (active()) setOpenError(errorMessage(failure))
        return null
      } finally {
        if (active()) setOpeningId(null)
      }
    },
    [referenceId],
  )

  const remove = useCallback(
    async (takeId: string): Promise<boolean> => {
      const reference = referenceId
      if (!mounted.current || currentReference.current !== reference) return false
      const operation = ++deleteOperation.current
      const active = () =>
        mounted.current &&
        currentReference.current === reference &&
        deleteOperation.current === operation
      setDeletingId(takeId)
      setDeleteError('')
      try {
        await deleteReferenceTake(reference, takeId)
        if (!active()) return false
        setTakes((current) => removeTakeSummary(current, takeId))
        setSavedId((current) => (current === takeId ? null : current))
        setListError('')
        return true
      } catch (failure) {
        if (active()) setDeleteError(errorMessage(failure))
        return false
      } finally {
        if (active()) setDeletingId(null)
      }
    },
    [referenceId],
  )

  const compare = useCallback(
    async (pair: readonly [string, string]): Promise<[VocalTakeDetail, VocalTakeDetail] | null> => {
      const reference = referenceId
      if (!mounted.current || currentReference.current !== reference) return null
      const operation = ++compareOperation.current
      const active = () =>
        mounted.current &&
        currentReference.current === reference &&
        compareOperation.current === operation
      setComparing(true)
      setComparisonError('')
      try {
        const [first, second] = await Promise.all([
          getReferenceTake(reference, pair[0]),
          getReferenceTake(reference, pair[1]),
        ])
        return active() ? [first, second] : null
      } catch (failure) {
        if (active()) setComparisonError(errorMessage(failure))
        return null
      } finally {
        if (active()) setComparing(false)
      }
    },
    [referenceId],
  )

  const clearComparisonError = useCallback(() => setComparisonError(''), [])
  const reportComparisonError = useCallback((message: string) => setComparisonError(message), [])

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
    reportOpenError,
    open,
    deletingId,
    deleteError,
    remove,
    comparing,
    comparisonError,
    clearComparisonError,
    reportComparisonError,
    compare,
  }
}
