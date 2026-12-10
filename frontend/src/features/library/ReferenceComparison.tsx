import { useEffect, useMemo, useState } from 'react'
import { AUDIO_ACCEPT, importAudio, type LabAudio } from '../../audio/wav'
import { useMicrophone } from '../../hooks/useMicrophone'
import { compareReferencePerformance } from '../../services/api/references'
import type { ComparisonResult, NoteVerdict } from '../../types/comparison'
import type { ReferenceTrackDetail } from '../../types/reference'
import { errorMessage } from '../../utils/errors'
import {
  VERDICT_CLASS,
  VERDICT_LABELS,
  buildComparisonOverlay,
  formatCents,
  formatPercent,
  formatScore,
  formatSignedSeconds,
  noteLabel,
} from './comparisonFormat'
import { ReferencePianoRoll } from './ReferencePianoRoll'

const COMPARISON_LIMITS = { maxBytes: 64 * 1024 * 1024, maxSeconds: 120 }
const VERDICT_ORDER: NoteVerdict[] = [
  'correct',
  'sharp',
  'flat',
  'octave',
  'wrong_note',
  'missed',
  'extra',
]

interface ReferenceComparisonProps {
  detail: ReferenceTrackDetail
}

export function ReferenceComparison({ detail }: ReferenceComparisonProps) {
  const sequence = detail.note_sequence
  const [audio, setAudio] = useState<LabAudio | null>(null)
  const [result, setResult] = useState<ComparisonResult | null>(null)
  const [busy, setBusy] = useState<'import' | 'compare' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [voice, setVoice] = useState('')
  const [start, setStart] = useState('')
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

  const overlay = useMemo(() => (result ? buildComparisonOverlay(result) : []), [result])

  const blocked = busy !== null || microphone.state !== 'idle'

  async function record() {
    if (blocked) return
    setError(null)
    try {
      const captured = await microphone.start(COMPARISON_LIMITS)
      if (captured) {
        setAudio(captured)
        setResult(null)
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
    setBusy('compare')
    try {
      setResult(
        await compareReferencePerformance(detail.id, audio.blob, {
          voice: voice === '' ? undefined : Number(voice),
          startSeconds,
        }),
      )
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(null)
    }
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

          {audio && (
            <div className="comparison-audio">
              <audio src={previewUrl ?? undefined} controls preload="metadata" />
              <div className="comparison-audio__meta">
                <strong>{audio.name}</strong>
                <span>{audio.durationSeconds.toFixed(1)} s</span>
              </div>
              <button
                type="button"
                className="button button--ghost button--small"
                onClick={() => {
                  setAudio(null)
                  setResult(null)
                }}
                disabled={blocked}
              >
                Descartar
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

          {result && (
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
                {VERDICT_ORDER.map((verdict) => {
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
                  Referência em roxo; execução colorida por veredito. Notas faltantes aparecem
                  tracejadas.
                </p>
                <ReferencePianoRoll
                  notes={overlay}
                  durationSeconds={detail.duration_seconds}
                  height={260}
                  showPlayer={false}
                  emptyMessage="Sem notas para exibir."
                />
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
