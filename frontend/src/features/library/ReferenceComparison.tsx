import { useEffect, useMemo, useState } from 'react'
import { AUDIO_ACCEPT, importAudio, type LabAudio } from '../../audio/wav'
import { useMicrophone } from '../../hooks/useMicrophone'
import { compareReferencePerformance } from '../../services/api/references'
import type { ComparisonResult, NoteVerdict } from '../../types/comparison'
import type { ReferenceTrackDetail } from '../../types/reference'
import { errorMessage } from '../../utils/errors'
import { ComparisonNoteDetails } from './ComparisonNoteDetails'
import {
  VERDICT_CLASS,
  VERDICT_LABELS,
  VERDICT_ORDER,
  buildComparisonLayers,
  describeSelection,
  formatCents,
  formatPercent,
  formatScore,
  formatSignedSeconds,
  noteLabel,
  type ComparisonSelectionKind,
} from './comparisonFormat'
import { ReferencePianoRoll } from './ReferencePianoRoll'

const COMPARISON_LIMITS = { maxBytes: 64 * 1024 * 1024, maxSeconds: 120 }

interface ReferenceComparisonProps {
  detail: ReferenceTrackDetail
}

interface SelectedRollNote {
  kind: ComparisonSelectionKind
  sourceId: string
  noteId: string
}

export function ReferenceComparison({ detail }: ReferenceComparisonProps) {
  const sequence = detail.note_sequence
  const [audio, setAudio] = useState<LabAudio | null>(null)
  const [result, setResult] = useState<ComparisonResult | null>(null)
  const [busy, setBusy] = useState<'import' | 'compare' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [voice, setVoice] = useState('')
  const [start, setStart] = useState('')
  const [selected, setSelected] = useState<SelectedRollNote | null>(null)
  const [comparisonVersion, setComparisonVersion] = useState(0)
  const microphone = useMicrophone()

  const voices = useMemo(() => {
    const unique = new Set<number>()
    for (const note of sequence?.notes ?? []) unique.add(note.voice)
    return [...unique].sort((left, right) => left - right)
  }, [sequence])

  const previewUrl = useMemo(() => (audio ? URL.createObjectURL(audio.blob) : null), [audio])
  useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
    },
    [previewUrl],
  )

  const roll = useMemo(() => (result ? buildComparisonLayers(result) : null), [result])

  const executionTrajectory = useMemo(
    () =>
      (result?.user_pitch_trajectory ?? []).map((sample) => ({
        timeSeconds: sample.time_seconds,
        frequencyHz: sample.frequency_hz,
        confidence: sample.confidence,
      })),
    [result],
  )

  const focusStart = useMemo(() => {
    const starts = (result?.user_notes ?? [])
      .map((note) => note.start_seconds)
      .filter((value) => Number.isFinite(value))
    return starts.length > 0 ? Math.min(...starts) : null
  }, [result])

  const selection = useMemo(
    () =>
      selected && roll ? describeSelection(roll.index, selected.kind, selected.sourceId) : null,
    [selected, roll],
  )

  const blocked = busy !== null || microphone.state !== 'idle'

  async function record() {
    if (blocked) return
    setError(null)
    try {
      const captured = await microphone.start(COMPARISON_LIMITS)
      if (captured) {
        setAudio(captured)
        setResult(null)
        setSelected(null)
      }
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }

  async function load(file: File | null) {
    if (!file || blocked) return
    setError(null)
    setBusy('import')
    try {
      setAudio(await importAudio(file, COMPARISON_LIMITS))
      setResult(null)
      setSelected(null)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(null)
    }
  }

  async function compare() {
    if (!audio || blocked) return

    let startSeconds: number | undefined
    const trimmedStart = start.trim()
    if (trimmedStart) {
      const parsed = Number(trimmedStart.replace(',', '.'))
      if (!Number.isFinite(parsed) || parsed < 0) {
        setError('O início na referência deve ser um número não negativo.')
        return
      }
      startSeconds = parsed
    }

    setError(null)
    setResult(null)
    setSelected(null)
    setBusy('compare')
    try {
      setResult(
        await compareReferencePerformance(detail.id, audio.blob, {
          voice: voice === '' ? undefined : Number(voice),
          startSeconds,
        }),
      )
      setComparisonVersion((version) => version + 1)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(null)
    }
  }

  function discardAudio() {
    setAudio(null)
    setResult(null)
    setSelected(null)
  }

  function selectRollNote(note: { layer?: string; sourceId?: string; id: string } | null) {
    if (!note) {
      setSelected(null)
      return
    }
    setSelected({
      kind: note.layer === 'reference' ? 'reference' : 'identified',
      sourceId: note.sourceId ?? note.id,
      noteId: note.id,
    })
  }

  const canCompare = Boolean(sequence && sequence.notes.length > 0)

  return (
    <section className="detail-section" aria-labelledby="comparison-title">
      <div className="detail-section__header">
        <h3 id="comparison-title">Comparar sua execução</h3>
        {result && (
          <span className="detail-section__tag">{formatScore(result.summary.overall_score)}</span>
        )}
      </div>

      {!canCompare ? (
        <p className="detail-section__empty">
          Defina a sequência de notas esperadas para poder comparar uma gravação da sua voz.
        </p>
      ) : (
        <>
          <p className="comparison-intro">
            Grave ou importe sua voz até {COMPARISON_LIMITS.maxSeconds} segundos. A análise usa o
            mesmo pYIN da extração e alinha automaticamente o trecho executado à referência.
          </p>

          <div className="comparison-capture">
            <label className="comparison-file">
              <span>Arquivo de voz</span>
              <input
                type="file"
                accept={AUDIO_ACCEPT}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0] ?? null
                  event.currentTarget.value = ''
                  void load(file)
                }}
                disabled={blocked}
              />
            </label>

            {microphone.state === 'recording' ? (
              <button type="button" className="button button--danger" onClick={microphone.stop}>
                Parar gravação ({microphone.elapsedSeconds.toFixed(1)} s)
              </button>
            ) : (
              <button type="button" className="button" onClick={record} disabled={blocked}>
                {microphone.state === 'opening'
                  ? 'Abrindo microfone…'
                  : microphone.state === 'stopping'
                    ? 'Finalizando…'
                    : 'Gravar voz'}
              </button>
            )}
          </div>

          {audio && !result && (
            <div className="comparison-audio">
              <audio src={previewUrl ?? undefined} controls preload="metadata" />
              <div className="comparison-audio__meta">
                <strong>{audio.name}</strong>
                <span>{audio.durationSeconds.toFixed(1)} s</span>
              </div>
              <button
                type="button"
                className="button button--ghost button--small"
                onClick={discardAudio}
                disabled={blocked}
              >
                Descartar
              </button>
            </div>
          )}

          {audio && result && (
            <div className="comparison-audio comparison-audio--compact">
              <div className="comparison-audio__meta">
                <strong>{audio.name}</strong>
                <span>{audio.durationSeconds.toFixed(1)} s · comparação carregada</span>
              </div>
              <button
                type="button"
                className="button button--ghost button--small"
                onClick={discardAudio}
                disabled={blocked}
              >
                Nova execução
              </button>
            </div>
          )}

          <div className="comparison-options">
            {voices.length > 1 && (
              <label className="field">
                <span>Voz da referência</span>
                <select
                  value={voice}
                  onChange={(event) => setVoice(event.currentTarget.value)}
                  disabled={blocked}
                >
                  <option value="">Todas as vozes</option>
                  {voices.map((item) => (
                    <option key={item} value={String(item)}>
                      Voz {item}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">
              <span>Início na referência (s)</span>
              <input
                type="text"
                inputMode="decimal"
                value={start}
                placeholder="Automático"
                onChange={(event) => setStart(event.currentTarget.value)}
                disabled={blocked}
              />
            </label>
            <button
              type="button"
              className="button button--primary comparison-options__action"
              onClick={compare}
              disabled={!audio || blocked}
            >
              {busy === 'compare' ? 'Comparando…' : 'Comparar execução'}
            </button>
          </div>

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          {result && roll && (
            <div className="comparison-report">
              <div className="comparison-summary">
                <div className="comparison-score">
                  <strong>{formatScore(result.summary.overall_score)}</strong>
                  <span>pontuação geral</span>
                </div>
                <dl className="metadata-grid comparison-metrics">
                  <div>
                    <dt>Notas corretas</dt>
                    <dd>
                      {result.summary.correct}/{result.summary.evaluated_reference_notes}
                    </dd>
                  </div>
                  <div>
                    <dt>Afinação</dt>
                    <dd>{formatPercent(result.summary.pitch_accuracy)}</dd>
                  </div>
                  <div>
                    <dt>Tempo</dt>
                    <dd>{formatPercent(result.summary.timing_accuracy)}</dd>
                  </div>
                  <div>
                    <dt>Duração</dt>
                    <dd>{formatPercent(result.summary.duration_accuracy)}</dd>
                  </div>
                  <div>
                    <dt>Desvio médio</dt>
                    <dd>
                      {result.summary.mean_absolute_cents === null
                        ? '—'
                        : `${Math.round(result.summary.mean_absolute_cents)} ¢`}
                    </dd>
                  </div>
                  <div>
                    <dt>Alinhamento</dt>
                    <dd>
                      {formatSignedSeconds(result.alignment_offset_seconds)} ·{' '}
                      {formatPercent(result.alignment_confidence)}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="comparison-counts">
                {VERDICT_ORDER.map((verdict: NoteVerdict) => {
                  const count = result.summary[verdict]
                  if (count === 0) return null
                  return (
                    <span
                      key={verdict}
                      className={`comparison-chip comparison-chip--${VERDICT_CLASS[verdict]}`}
                    >
                      {count} {VERDICT_LABELS[verdict]}
                    </span>
                  )
                })}
              </div>

              {result.warnings.length > 0 && (
                <ul className="comparison-warnings">
                  {result.warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              )}

              <div>
                <h4 className="comparison-subtitle">Mapa da comparação</h4>
                <p className="comparison-hint">
                  Roxo: notas esperadas. Blocos coloridos: sua execução. Curva ciano: sua
                  trajetória. Clique em uma nota para ver a avaliação.
                </p>
                <ReferencePianoRoll
                  key={comparisonVersion}
                  notes={roll.executionNotes}
                  referenceNotes={roll.referenceNotes}
                  trajectory={executionTrajectory}
                  trajectoryLabel="Sua execução"
                  durationSeconds={detail.duration_seconds}
                  audioSrc={previewUrl ?? undefined}
                  audioOffsetSeconds={result.alignment_offset_seconds}
                  initialFocusSeconds={focusStart}
                  height={300}
                  showPlayer={true}
                  selectedNoteId={selected?.noteId ?? null}
                  onSelectNote={selectRollNote}
                  emptyMessage="Sem notas para exibir."
                />
                <ul
                  className="comparison-verdict-legend"
                  aria-label="Legenda dos vereditos da comparação"
                >
                  {VERDICT_ORDER.map((verdict) => (
                    <li key={verdict}>
                      <span
                        className={`comparison-verdict-swatch comparison-verdict-swatch--${verdict}`}
                        aria-hidden="true"
                      />
                      {VERDICT_LABELS[verdict]}
                    </li>
                  ))}
                </ul>
                {selection && (
                  <ComparisonNoteDetails selection={selection} onClose={() => setSelected(null)} />
                )}
              </div>

              <div>
                <h4 className="comparison-subtitle">Relatório por nota</h4>
                <div className="note-table__scroll">
                  <table className="note-table comparison-table">
                    <thead>
                      <tr>
                        <th scope="col">Referência</th>
                        <th scope="col">Execução</th>
                        <th scope="col">Veredito</th>
                        <th scope="col">Desvio</th>
                        <th scope="col">Tempo</th>
                        <th scope="col">Pontuação</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.assessments.map((assessment, index) => (
                        <tr
                          key={`${assessment.reference_note_id ?? 'extra'}-${
                            assessment.user_note_id ?? 'missing'
                          }-${index}`}
                        >
                          <td>
                            {noteLabel(assessment.reference_midi)}
                            {assessment.reference_start_seconds === null
                              ? ''
                              : ` · ${assessment.reference_start_seconds.toFixed(2)} s`}
                          </td>
                          <td>
                            {noteLabel(assessment.user_midi)}
                            {assessment.user_start_seconds === null
                              ? ''
                              : ` · ${assessment.user_start_seconds.toFixed(2)} s`}
                          </td>
                          <td>
                            <span
                              className={`comparison-chip comparison-chip--${VERDICT_CLASS[assessment.verdict]}`}
                            >
                              {VERDICT_LABELS[assessment.verdict]}
                            </span>
                          </td>
                          <td>{formatCents(assessment.cents_offset)}</td>
                          <td>{formatSignedSeconds(assessment.timing_offset_seconds)}</td>
                          <td>{formatPercent(assessment.score)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  )
}
