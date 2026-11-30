import { useState } from 'react'
import { LIVE_MAX_OPTIONS_HZ, LIVE_MIN_HZ, type LiveMaxHz } from '../../audio/live/protocol'
import { StatusBadge, type StatusTone } from '../../components/StatusBadge'
import { useLivePitch } from '../../hooks/useLivePitch'
import { formatCents, formatNumber } from '../lab/format'
import { describeFrequency } from '../lab/pitchSummary'
import { LiveChart } from './LiveChart'
import { VERTICAL_ZOOM_OPTIONS } from './pianoRoll'
import './LivePage.css'

export function LivePage() {
  const live = useLivePitch()
  const [maxHz, setMaxHz] = useState<LiveMaxHz>(1000)
  const [plotMax, setPlotMax] = useState<LiveMaxHz>(maxHz)
  const [verticalSpan, setVerticalSpan] = useState<number | null>(36)
  const [showNotes, setShowNotes] = useState(true)
  const listening = live.phase === 'listening'
  const opening = live.phase === 'opening'
  const presentation = live.presentation
  const frequency = presentation.frequencyHz
  const note = frequency === null ? null : describeFrequency(frequency)
  const retained = presentation.state === 'retained'
  const retainedMs = Math.round(presentation.ageSeconds * 1000)
  let tone: StatusTone = 'neutral'
  if (live.error) tone = 'negative'
  else if (!retained && frequency !== null) tone = 'positive'

  let status = 'Aguardando microfone'
  if (opening) status = 'Iniciando microfone'
  if (live.phase === 'stopped') status = 'Monitor parado'
  if (live.phase === 'failed') status = 'Erro no monitor'
  if (listening) {
    if (presentation.state === 'missing') status = 'Captura indisponível'
    else if (presentation.state === 'quiet') status = 'Silêncio'
    else if (presentation.state === 'uncertain') status = 'Pitch incerto'
    else if (presentation.state === 'retained') status = 'Pitch retido'
    else status = 'Escutando'
  }

  return (
    <main className="live-page">
      <header className="live-header">
        <div>
          <h1>Afinação ao vivo</h1>
          <p>Monitor experimental. O áudio fica no seu navegador.</p>
        </div>
        <div role="status">
          <StatusBadge tone={tone} label={status} />
        </div>
      </header>

      <div className="live-layout">
        <section className="live-panel" aria-labelledby="live-settings">
          <h2 id="live-settings">Microfone</h2>
          <label className="live-field">
            Faixa de detecção
            <select
              value={maxHz}
              disabled={listening || opening}
              onChange={(event) => setMaxHz(Number(event.currentTarget.value) as LiveMaxHz)}
            >
              {LIVE_MAX_OPTIONS_HZ.map((limit) => (
                <option key={limit} value={limit}>
                  {LIVE_MIN_HZ}–{limit} Hz
                </option>
              ))}
            </select>
          </label>
          {listening || opening ? (
            <button type="button" className="live-button" onClick={live.stop}>
              {opening ? 'Cancelar' : 'Parar monitor'}
            </button>
          ) : (
            <button
              type="button"
              className="live-button live-button-start"
              onClick={() => {
                setPlotMax(maxHz)
                live.start(maxHz)
              }}
            >
              Iniciar monitor
            </button>
          )}
          {live.error && (
            <p className="live-error" role="alert">
              {live.error}
            </p>
          )}
        </section>

        <section className="live-panel" aria-labelledby="live-readout">
          <h2 id="live-readout">Afinação atual</h2>
          <dl className={retained ? 'live-readout live-readout--retained' : 'live-readout'}>
            <div>
              <dt>Nota</dt>
              <dd className="live-note">{note ? note.name + note.octave : '—'}</dd>
            </div>
            <div>
              <dt>Frequência</dt>
              <dd>{frequency === null ? '—' : formatNumber(frequency) + ' Hz'}</dd>
            </div>
            <div>
              <dt>Oitava</dt>
              <dd>{note?.octave ?? '—'}</dd>
            </div>
            <div>
              <dt>Desvio da nota</dt>
              <dd>{formatCents(note?.cents ?? null)}</dd>
            </div>
          </dl>
          {retained && (
            <p className="live-retained-note">
              Última leitura confiável há {retainedMs} ms. Valor retido temporariamente; será
              descartado se a incerteza continuar.
            </p>
          )}
        </section>

        <section className="live-panel live-history" aria-labelledby="live-history">
          <div className="live-history-heading">
            <h2 id="live-history">Piano roll</h2>
            <div className="live-history-tools">
              <label className="live-toggle">
                <input
                  type="checkbox"
                  checked={showNotes}
                  onChange={(event) => setShowNotes(event.currentTarget.checked)}
                />
                Notas
              </label>
              <label className="live-zoom">
                Zoom vertical
                <select
                  value={verticalSpan ?? 'all'}
                  onChange={(event) => {
                    const value = event.currentTarget.value
                    setVerticalSpan(value === 'all' ? null : Number(value))
                  }}
                >
                  {VERTICAL_ZOOM_OPTIONS.map((option) => (
                    <option key={option.label} value={option.semitones ?? 'all'}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <span>Últimos 10 s</span>
            </div>
          </div>
          <LiveChart
            history={live.history}
            presentation={presentation}
            timeSeconds={live.timeSeconds}
            active={opening || listening}
            maxHz={plotMax}
            verticalSpan={verticalSpan}
            showNotes={showNotes}
          />
        </section>
      </div>
    </main>
  )
}
