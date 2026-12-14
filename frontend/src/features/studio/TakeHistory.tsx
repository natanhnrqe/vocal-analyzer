import { useState } from 'react'
import type { VocalTakeSummary } from '../../types/take.ts'
import {
  comparisonPair,
  formatTakeDate,
  formatTakeSummary,
  toggleTakeComparison,
} from './takeFormat.ts'
import type { TakeListState } from './useTakeHistory.ts'

interface TakeHistoryProps {
  takes: readonly VocalTakeSummary[]
  listState: TakeListState
  listError: string
  onReload: () => void
  canSave: boolean
  saving: boolean
  saved: boolean
  saveError: string
  onSave: (name: string) => Promise<boolean>
  loadedTakeId: string | null
  openingId: string | null
  openError: string
  onOpen: (takeId: string) => void
  deletingId: string | null
  deleteError: string
  onDelete: (takeId: string) => void
  comparing: boolean
  comparisonError: string
  comparisonActive: boolean
  onCompare: (pair: readonly [string, string]) => void
  onClearComparison: () => void
}

export function TakeHistory({
  takes,
  listState,
  listError,
  onReload,
  canSave,
  saving,
  saved,
  saveError,
  onSave,
  loadedTakeId,
  openingId,
  openError,
  onOpen,
  deletingId,
  deleteError,
  onDelete,
  comparing,
  comparisonError,
  comparisonActive,
  onCompare,
  onClearComparison,
}: TakeHistoryProps) {
  const [name, setName] = useState('')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null)
  const selected = selectedIds.filter((id) => takes.some((take) => take.id === id))
  const pair = comparisonPair(selected)

  async function submit() {
    if (saving) return
    const success = await onSave(name)
    if (success) setName('')
  }

  function toggle(takeId: string) {
    if (comparisonActive) return
    setSelectedIds((current) =>
      toggleTakeComparison(
        current.filter((id) => takes.some((take) => take.id === id)),
        takeId,
      ),
    )
  }

  function clearComparison() {
    setSelectedIds([])
    onClearComparison()
  }

  return (
    <aside className="studio-takes" aria-label="Histórico de execuções">
      <div className="studio-takes__header">
        <h2>Execuções salvas</h2>
        <button
          className="studio-action studio-action--minimal"
          type="button"
          onClick={onReload}
          disabled={listState === 'loading'}
        >
          Atualizar
        </button>
      </div>

      {canSave && (
        <div className="studio-takes__save">
          <label className="field">
            <span>Nome (opcional)</span>
            <input
              type="text"
              value={name}
              maxLength={120}
              placeholder="Padrão: execução com data e hora"
              onChange={(event) => setName(event.currentTarget.value)}
              disabled={saving}
            />
          </label>
          <button
            className="studio-action studio-action--primary"
            type="button"
            onClick={() => void submit()}
            disabled={saving}
          >
            {saving ? 'Salvando…' : 'Salvar execução'}
          </button>
        </div>
      )}
      {!canSave && loadedTakeId && (
        <p className="studio-takes__status" role="status">
          Execução do histórico aberta em revisão.
        </p>
      )}
      {!canSave && !loadedTakeId && saved && (
        <p className="studio-takes__status" role="status">
          Execução salva no histórico.
        </p>
      )}
      {saveError && (
        <p className="studio-message studio-message--error" role="alert">
          {saveError}
        </p>
      )}

      {listState === 'loading' && (
        <p className="studio-takes__status" role="status">
          Carregando histórico…
        </p>
      )}
      {listState === 'error' && (
        <div className="studio-takes__failure" role="alert">
          <p>{listError}</p>
          <button className="studio-action" type="button" onClick={onReload}>
            Recarregar histórico
          </button>
        </div>
      )}
      {listState === 'ready' && takes.length === 0 && (
        <p className="studio-takes__status">
          Nenhuma execução salva. Finalize uma execução e use “Salvar execução”.
        </p>
      )}
      {takes.length > 0 && (
        <ul className="studio-takes__list">
          {takes.map((take) => {
            const isLoaded = take.id === loadedTakeId
            return (
              <li
                key={take.id}
                className={isLoaded ? 'studio-takes__item is-loaded' : 'studio-takes__item'}
              >
                <input
                  type="checkbox"
                  checked={selected.includes(take.id)}
                  disabled={comparisonActive || comparing}
                  onChange={() => toggle(take.id)}
                  aria-label={`Selecionar ${take.name} para comparar`}
                />
                <div className="studio-takes__info">
                  <strong>{take.name}</strong>
                  <span>
                    {formatTakeDate(take.created_at)} · {formatTakeSummary(take)}
                  </span>
                </div>
                <div className="studio-takes__actions">
                  <button
                    className="studio-action studio-action--minimal"
                    type="button"
                    onClick={() => onOpen(take.id)}
                    disabled={openingId !== null || deletingId !== null}
                    aria-label={`Abrir ${take.name}`}
                  >
                    {openingId === take.id ? 'Abrindo…' : 'Abrir'}
                  </button>
                  <button
                    className="studio-action studio-action--minimal studio-action--danger"
                    type="button"
                    onClick={() => {
                      if (confirmingDelete === take.id) {
                        setConfirmingDelete(null)
                        onDelete(take.id)
                      } else {
                        setConfirmingDelete(take.id)
                      }
                    }}
                    disabled={deletingId !== null || openingId !== null}
                    aria-label={
                      confirmingDelete === take.id
                        ? `Confirmar exclusão de ${take.name}`
                        : `Excluir ${take.name}`
                    }
                  >
                    {deletingId === take.id
                      ? 'Excluindo…'
                      : confirmingDelete === take.id
                        ? 'Confirmar'
                        : 'Excluir'}
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {openError && (
        <p className="studio-message studio-message--error" role="alert">
          {openError}
        </p>
      )}
      {deleteError && (
        <p className="studio-message studio-message--error" role="alert">
          {deleteError}
        </p>
      )}

      {comparisonActive ? (
        <div className="studio-takes__comparison" role="status">
          <span>Comparando duas execuções salvas.</span>
          <button
            className="studio-action studio-action--minimal"
            type="button"
            onClick={clearComparison}
          >
            Encerrar comparação
          </button>
        </div>
      ) : (
        <div className="studio-takes__comparison">
          <span>
            {pair ? 'Duas execuções selecionadas.' : 'Selecione duas execuções para comparar.'}
          </span>
          <button
            className="studio-action"
            type="button"
            disabled={!pair || comparing}
            onClick={() => pair && onCompare(pair)}
          >
            {comparing ? 'Carregando comparação…' : 'Comparar selecionadas'}
          </button>
        </div>
      )}
      {comparisonError && (
        <p className="studio-message studio-message--error" role="alert">
          {comparisonError}
        </p>
      )}
    </aside>
  )
}
