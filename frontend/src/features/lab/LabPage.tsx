import { useEffect, useState, type FormEvent } from 'react'
import { importAudio, type LabAudio } from '../../audio/wav'
import { StatusBadge } from '../../components/StatusBadge'
import { useMicrophone } from '../../hooks/useMicrophone'
import { getPitchConfig, requestPitchAnalysis } from '../../services/api/pitch'
import type { PitchAnalysis, PitchAnalysisConfig } from '../../types/analysis'
import { AudioPanel } from './AudioPanel'
import { PitchSettings, ReferencePanel, type ReferenceChoice } from './LabSettings'
import { PitchResults } from './PitchResults'
import { REFERENCE_NOTES, midiToFrequency, positiveNumber } from './pitchSummary'
import './LabPage.css'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Não foi possível concluir a operação.'
}

export function LabPage() {
  const [config, setConfig] = useState<PitchAnalysisConfig | null>(null)
  const [configError, setConfigError] = useState<string | null>(null)
  const [configAttempt, setConfigAttempt] = useState(0)
  const [fmin, setFmin] = useState('')
  const [fmax, setFmax] = useState<number | null>(null)
  const [reference, setReference] = useState<ReferenceChoice>('')
  const [manualHz, setManualHz] = useState('')
  const [audio, setAudio] = useState<LabAudio | null>(null)
  const [analysis, setAnalysis] = useState<PitchAnalysis | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [analyzing, setAnalyzing] = useState(false)
  const microphone = useMicrophone()
  const busy = microphone.state !== 'idle' || importing || analyzing
  const limits = config
    ? { maxBytes: config.max_audio_bytes, maxSeconds: config.max_duration_seconds }
    : null

  useEffect(() => {
    let active = true
    getPitchConfig().then(
      (result) => {
        if (!active) return
        setConfig(result)
        setFmin(String(result.fmin_hz))
        setFmax(result.fmax_hz)
      },
      (failure: unknown) => {
        if (active) setConfigError(errorMessage(failure))
      },
    )
    return () => {
      active = false
    }
  }, [configAttempt])

  function replaceAudio(next: LabAudio | null) {
    setAudio(next)
    setAnalysis(null)
  }

  async function recordAudio() {
    if (!limits || busy) return
    setError(null)
    try {
      const next = await microphone.start(limits)
      if (next) replaceAudio(next)
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }

  async function loadAudio(file: File) {
    if (!limits || busy) return
    setError(null)
    setAnalysis(null)
    setImporting(true)
    try {
      replaceAudio(await importAudio(file, limits))
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setImporting(false)
    }
  }

  async function runAnalysis(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!audio || fmax === null || busy) return

    const fminHz = positiveNumber(fmin)
    if (fminHz === null || fminHz >= fmax) {
      setError('Informe um fmin positivo e menor que fmax.')
      return
    }

    setError(null)
    setAnalysis(null)
    setAnalyzing(true)
    try {
      setAnalysis(await requestPitchAnalysis(audio.blob, { fminHz, fmaxHz: fmax }))
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setAnalyzing(false)
    }
  }

  const referenceHz =
    reference === 'manual'
      ? positiveNumber(manualHz)
      : reference
        ? midiToFrequency(REFERENCE_NOTES[reference])
        : null

  let status = 'Aguardando áudio'
  if (analysis) status = 'Análise concluída'
  else if (audio) status = 'Áudio pronto'
  if (error || configError) status = 'Erro'
  if (importing) status = 'Validando áudio'
  if (analyzing) status = 'Analisando'
  if (microphone.state === 'opening') status = 'Solicitando microfone'
  if (microphone.state === 'recording') status = 'Gravando'
  if (microphone.state === 'stopping') status = 'Finalizando gravação'

  return (
    <main className="lab">
      <header className="lab-header">
        <div>
          <h1>Vocal Analyzer Lab</h1>
          <p>Grave ou importe sua voz para acompanhar a frequência fundamental.</p>
        </div>
        <div role="status">
          <StatusBadge
            tone={status === 'Erro' ? 'negative' : !busy && audio ? 'positive' : 'neutral'}
            label={status}
          />
        </div>
      </header>

      {configError && (
        <div className="lab-message" role="alert">
          <p>{configError}</p>
          <button
            className="lab-link"
            type="button"
            onClick={() => {
              setConfigError(null)
              setConfigAttempt((current) => current + 1)
            }}
          >
            Tentar novamente
          </button>
        </div>
      )}
      {!config && !configError && (
        <p className="lab-hint" role="status">
          Carregando configuração da API…
        </p>
      )}

      <div className="lab-workspace">
        <form className="lab-controls" onSubmit={runAnalysis} noValidate>
          <AudioPanel
            audio={audio}
            limits={limits}
            microphone={microphone}
            busy={busy}
            onRecord={recordAudio}
            onImport={loadAudio}
            onDiscard={() => {
              setError(null)
              replaceAudio(null)
            }}
          />
          <ReferencePanel
            choice={reference}
            manualHz={manualHz}
            onChoice={setReference}
            onManualHz={setManualHz}
          />
          <PitchSettings
            config={config}
            fmin={fmin}
            fmax={fmax}
            disabled={!config || busy}
            onFmin={setFmin}
            onFmax={setFmax}
          />
          <button type="submit" className="lab-button lab-button-primary" disabled={!audio || busy}>
            {analyzing ? 'Analisando áudio…' : 'Analisar pitch'}
          </button>
          {error && (
            <p className="lab-message" role="alert">
              {error}
            </p>
          )}
        </form>
        <PitchResults
          analysis={analysis}
          referenceHz={referenceHz}
          analyzing={analyzing}
          audioName={audio?.name ?? null}
        />
      </div>
    </main>
  )
}
