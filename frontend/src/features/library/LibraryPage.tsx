import { useEffect, useRef, useState } from 'react'
import { createReference, getReference, listReferences } from '../../services/api/references'
import type {
  ReferenceImportInput,
  ReferenceTrackDetail,
  ReferenceTrackSummary,
} from '../../types/reference'
import { errorMessage } from '../../utils/errors'
import { ReferenceDetail } from './ReferenceDetail'
import { ReferenceImportForm } from './ReferenceImportForm'
import { ReferenceList } from './ReferenceList'
import { summaryFromDetail } from './referenceFormat'
import './LibraryPage.css'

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

    listReferences().then(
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
    }
  }, [refreshToken])

  useEffect(() => {
    const id = selectedId
    if (!id) return

    let active = true

    getReference(id).then(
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
    }
  }, [selectedId, detailToken])

  async function handleCreate(input: ReferenceImportInput) {
    const created = await createReference(input)
    setShowImport(false)
    selectTrack(created.id)
    setDetail(created)
    setDetailLoading(false)
    reloadList()
  }

  function handleUpdated(updated: ReferenceTrackDetail) {
    setDetail(updated)
    setTracks((current) =>
      current.map((track) => (track.id === updated.id ? summaryFromDetail(updated) : track)),
    )
  }

  function handleDeleted() {
    selectTrack(null)
    reloadList()
  }

  return (
    <main className="library-page">
      <header className="library-header">
        <div>
          <p className="library-eyebrow">Marco 2 · Biblioteca</p>
          <h1>Músicas de referência</h1>
          <p className="library-lead">
            Organize os áudios que servirão de referência para a prática. As notas esperadas,
            a reprodução sincronizada e a comparação com a sua voz entram nas próximas etapas.
          </p>
        </div>
        <button
          type="button"
          className="button button--primary"
          aria-expanded={showImport}
          onClick={() => setShowImport((open) => !open)}
        >
          {showImport ? 'Fechar importação' : 'Importar áudio'}
        </button>
      </header>

      {showImport && (
        <ReferenceImportForm onCreate={handleCreate} onCancel={() => setShowImport(false)} />
      )}

      <div className="library-layout">
        <section className="library-panel" aria-labelledby="library-list-title">
          <header className="library-panel__header">
            <h2 id="library-list-title">Biblioteca</h2>
            <span className="library-panel__count">
              {tracks.length} {tracks.length === 1 ? 'música' : 'músicas'}
            </span>
          </header>

          {listLoading && (
            <p className="library-status" role="status">
              Carregando a biblioteca…
            </p>
          )}

          {!listLoading && listError && (
            <div className="library-error" role="alert">
              <p>{listError}</p>
              <button type="button" className="button button--ghost" onClick={reloadList}>
                Tentar novamente
              </button>
            </div>
          )}

          {!listLoading && !listError && (
            <ReferenceList
              tracks={tracks}
              selectedId={selectedId}
              onSelect={selectTrack}
            />
          )}

          {!listLoading && !listError && tracks.length === 0 && (
            <button
              type="button"
              className="button button--primary library-empty__action"
              onClick={() => setShowImport(true)}
            >
              Importar a primeira música
            </button>
          )}
        </section>

        <section
          className="library-panel library-panel--detail"
          aria-label="Detalhes da referência"
        >
          {!selectedId && !detailLoading && (
            <p className="library-empty">
              Selecione uma música da biblioteca para ver detalhes, editar metadados ou
              excluir a referência.
            </p>
          )}

          {selectedId && detailLoading && (
            <p className="library-status" role="status">
              Carregando detalhes…
            </p>
          )}

          {selectedId && !detailLoading && detailError && (
            <div className="library-error" role="alert">
              <p>{detailError}</p>
              <div className="library-error__actions">
                <button type="button" className="button button--ghost" onClick={reloadDetail}>
                  Tentar novamente
                </button>
                <button
                  type="button"
                  className="button button--ghost"
                  onClick={() => selectTrack(null)}
                >
                  Fechar detalhes
                </button>
              </div>
            </div>
          )}

          {selectedId && !detailLoading && !detailError && detail && (
            <ReferenceDetail
              key={detail.id}
              detail={detail}
              onUpdated={handleUpdated}
              onDeleted={handleDeleted}
            />
          )}
        </section>
      </div>
    </main>
  )
}
