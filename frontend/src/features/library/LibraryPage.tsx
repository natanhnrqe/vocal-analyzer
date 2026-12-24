import { useCallback, useEffect, useRef, useState } from 'react'
import { createReference, getReference, listReferences } from '../../services/api/references'
import type {
  ReferenceImportInput,
  ReferenceTrackDetail,
  ReferenceTrackSummary,
} from '../../types/reference'
import { errorMessage } from '../../utils/errors'
import { SongStudio } from '../studio/SongStudio'
import { StudioIcon } from '../studio/StudioIcon'
import { ReferenceImportForm } from './ReferenceImportForm'
import { summaryFromDetail } from './referenceFormat'
import './LibraryPage.css'
import '../studio/SongStudio.css'
import './ReferenceEditor.css'

export function LibraryPage() {
  const [tracks, setTracks] = useState<ReferenceTrackSummary[]>([])
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState<string | null>(null)
  const [refreshToken, setRefreshToken] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selectedIdRef = useRef<string | null>(null)
  const [detail, setDetail] = useState<ReferenceTrackDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [detailToken, setDetailToken] = useState(0)
  const [showImport, setShowImport] = useState(false)

  function selectTrack(id: string | null) {
    if (selectedIdRef.current === id) return
    selectedIdRef.current = id
    setSelectedId(id)
    setDetail(null)
    setDetailError(null)
    setDetailLoading(id !== null)
  }

  function reloadList() {
    setListLoading(true)
    setListError(null)
    setRefreshToken((token) => token + 1)
  }

  function reloadDetail() {
    setDetailLoading(true)
    setDetailError(null)
    setDetailToken((token) => token + 1)
  }

  useEffect(() => {
    let active = true
    const controller = new AbortController()

    listReferences({ signal: controller.signal }).then(
      (result) => {
        if (!active) return
        setTracks(result.items)
        setListLoading(false)

        const current = selectedIdRef.current
        const stillExists = result.items.some((item) => item.id === current)
        if (!stillExists) {
          const nextId = result.items[0]?.id ?? null
          selectedIdRef.current = nextId
          setSelectedId(nextId)
          setDetail(null)
          setDetailError(null)
          setDetailLoading(nextId !== null)
        }
      },
      (failure: unknown) => {
        if (!active) return
        setListError(errorMessage(failure))
        setListLoading(false)
      },
    )

    return () => {
      active = false
      controller.abort()
    }
  }, [refreshToken])

  useEffect(() => {
    const id = selectedId
    if (!id) return

    let active = true
    const controller = new AbortController()

    getReference(id, { signal: controller.signal }).then(
      (result) => {
        if (!active) return
        setDetail(result)
        setDetailLoading(false)
      },
      (failure: unknown) => {
        if (!active) return
        setDetail(null)
        setDetailError(errorMessage(failure))
        setDetailLoading(false)
      },
    )

    return () => {
      active = false
      controller.abort()
    }
  }, [selectedId, detailToken])

  async function handleCreate(input: ReferenceImportInput, options: { signal?: AbortSignal } = {}) {
    const created = await createReference(input, options)
    setShowImport(false)
    setTracks((current) => [summaryFromDetail(created), ...current])
    selectTrack(created.id)
    setDetail(created)
    setDetailLoading(false)
    reloadList()
  }

  const handleUpdated = useCallback((updated: ReferenceTrackDetail) => {
    if (selectedIdRef.current === updated.id) setDetail(updated)
    setTracks((current) =>
      current.map((track) => (track.id === updated.id ? summaryFromDetail(updated) : track)),
    )
  }, [])

  function handleDeleted(id: string) {
    setTracks((current) => current.filter((track) => track.id !== id))
    if (selectedIdRef.current === id) selectTrack(null)
    reloadList()
  }

  return (
    <main className="studio-page studio-page--library">
      <header className="studio-page__heading">
        <h1>Biblioteca</h1>
        <div className="studio-page__library">
          {tracks.length > 0 && (
            <label className="studio-song-picker">
              <span>Música de referência</span>
              <select
                value={selectedId ?? ''}
                onChange={(event) => selectTrack(event.currentTarget.value || null)}
              >
                {selectedId === null && <option value="">Escolher música</option>}
                {tracks.map((track) => (
                  <option key={track.id} value={track.id}>
                    {track.title}
                    {track.artist ? ` — ${track.artist}` : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            className="studio-action"
            type="button"
            aria-expanded={showImport}
            onClick={() => setShowImport((open) => !open)}
          >
            <StudioIcon name={showImport ? 'chevron' : 'plus'} size={16} />
            {showImport ? 'Fechar importação' : 'Importar áudio'}
          </button>
        </div>
      </header>

      {showImport && (
        <ReferenceImportForm onCreate={handleCreate} onCancel={() => setShowImport(false)} />
      )}

      {listError && (
        <div className="studio-notice" role="alert">
          <p>{listError}</p>
          <button type="button" className="studio-action" onClick={reloadList}>
            Tentar novamente
          </button>
        </div>
      )}
      {detailError && (
        <div className="studio-notice" role="alert">
          <p>{detailError}</p>
          <button type="button" className="studio-action" onClick={reloadDetail}>
            Tentar novamente
          </button>
        </div>
      )}
      {!detail && (listLoading || detailLoading) && (
        <p className="studio-notice" role="status">
          Carregando músicas…
        </p>
      )}
      {!listLoading && !listError && tracks.length === 0 && !showImport && (
        <section className="studio-welcome">
          <StudioIcon name="wave" size={34} />
          <h2>Importe uma música para começar</h2>
          <button
            className="studio-action studio-action--primary"
            type="button"
            onClick={() => setShowImport(true)}
          >
            <StudioIcon name="plus" size={16} /> Importar áudio
          </button>
        </section>
      )}
      {detail && detail.id === selectedId && (
        <SongStudio
          key={detail.id}
          detail={detail}
          onUpdated={handleUpdated}
          onDeleted={handleDeleted}
        />
      )}
    </main>
  )
}
