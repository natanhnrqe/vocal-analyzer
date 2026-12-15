import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  extractReferenceNotes,
  extractReferencePitchTrajectory,
  getReference,
  getReferencePitchTrajectory,
  getReferenceTake,
  referenceAudioUrl,
  type ReferenceVocalSource,
} from '../../services/api/references'
import type { ReferencePitchTrajectory, ReferenceTrackDetail } from '../../types/reference'
import { errorMessage } from '../../utils/errors'
import { ReferenceDetail } from '../library/ReferenceDetail'
import { ReferenceNoteInspector } from '../library/ReferenceNoteInspector'
import {
  buildPitchSegments,
  type PianoRollNote,
  type PianoRollPitchSample,
} from '../library/pianoRollModel'
import { firstPhraseTime } from '../library/referenceBlobs'
import { ReferenceVocalForm } from './ReferenceVocalForm'
import { StudioIcon } from './StudioIcon'
import { StudioRoll } from './StudioRoll'
import { TakeHistory } from './TakeHistory'
import {
  buildPracticeEvolution,
  equivalentPracticeTakes,
  type PracticeEvolution,
} from './practiceEvolution'
import { practiceRangeOf, singlePracticeRange, type PracticeRegion } from './practiceModel'
import { buildComparisonTakes, type ComparisonTake } from './takeComparisonModel'
import { formatStudioTime } from './studioRollCanvas'
import { livePassesToTake, takePassesToLive } from './takeTransfer'
import { useSongSession } from './useSongSession'
import { useTakeHistory } from './useTakeHistory'

const NO_SAMPLES: PianoRollPitchSample[] = []

/** Token de idempotência para reenvios do mesmo salvamento. */
function createClientToken() {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `take-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

interface SongStudioProps {
  detail: ReferenceTrackDetail
  onUpdated: (detail: ReferenceTrackDetail) => void
  onDeleted: (id: string) => void
}

function pitchSamples(result: ReferencePitchTrajectory | null): PianoRollPitchSample[] {
  return (
    result?.samples.map((point) => ({
      timeSeconds: point.time_seconds,
      frequencyHz: point.frequency_hz,
      confidence: point.confidence,
    })) ?? NO_SAMPLES
  )
}

export function SongStudio({ detail, onUpdated, onDeleted }: SongStudioProps) {
  const [panel, setPanel] = useState<'guide' | 'details' | null>(null)
  const [extracting, setExtracting] = useState(false)
  const [extractError, setExtractError] = useState('')
  const [trajectoryRequest, setTrajectoryRequest] = useState(0)
  const [trajectory, setTrajectory] = useState<{
    key: string
    samples: PianoRollPitchSample[]
    error?: string
  }>()
  const key = [detail.id, detail.note_sequence?.created_at, trajectoryRequest].join(':')

  useEffect(() => {
    let active = true
    void getReferencePitchTrajectory(detail.id).then(
      (result) => {
        if (active) setTrajectory({ key, samples: pitchSamples(result) })
      },
      (failure: unknown) => {
        if (active) setTrajectory({ key, samples: NO_SAMPLES, error: errorMessage(failure) })
      },
    )
    return () => {
      active = false
    }
  }, [detail.id, key])

  useEffect(() => {
    if (detail.processing_status !== 'processing' || extracting) return
    let active = true
    const poll = window.setInterval(() => {
      void getReference(detail.id).then(
        (result) => {
          if (active && result.processing_status !== 'processing') onUpdated(result)
        },
        () => {},
      )
    }, 3000)
    return () => {
      active = false
      window.clearInterval(poll)
    }
  }, [detail.id, detail.processing_status, extracting, onUpdated])

  const guideNotes = useMemo<PianoRollNote[]>(
    () =>
      detail.note_sequence?.notes.map((note) => ({
        id: note.id,
        midi: note.midi,
        startSeconds: note.start_seconds,
        endSeconds: note.end_seconds,
      })) ?? [],
    [detail.note_sequence],
  )
  const loaded = trajectory?.key === key ? trajectory : undefined
  const guideSamples = loaded?.samples ?? NO_SAMPLES
  const guideStatus = !loaded
    ? 'Carregando o contorno vocal…'
    : loaded.error
      ? 'Contorno indisponível'
      : guideSamples.length
        ? 'Sem pitch'
        : 'Sem contorno analisado'

  async function prepare(
    source: ReferenceVocalSource,
    vocal: File | undefined,
    replaceNotes: boolean,
  ) {
    if (extracting) return
    setExtracting(true)
    setExtractError('')
    try {
      if (detail.note_sequence && !replaceNotes) {
        const result = await extractReferencePitchTrajectory(detail.id, source, vocal)
        setTrajectory({ key, samples: pitchSamples(result) })
      } else {
        const updated = await extractReferenceNotes(detail.id, source, vocal)
        onUpdated(updated)
      }
      setPanel(null)
    } catch (failure) {
      setExtractError(errorMessage(failure))
    } finally {
      setExtracting(false)
    }
  }

  const notice = (
    <>
      {extracting ? (
        <p className="studio-message" role="status">
          Analisando a voz de referência…
        </p>
      ) : !loaded ? (
        <p className="studio-message" role="status">
          Carregando o contorno vocal…
        </p>
      ) : loaded.error ? (
        <div className="studio-guide-prompt" role="alert">
          <span>{loaded.error}</span>
          <button
            className="studio-action"
            type="button"
            onClick={() => setTrajectoryRequest((attempt) => attempt + 1)}
          >
            Recarregar contorno
          </button>
        </div>
      ) : (
        guideSamples.length === 0 && (
          <div className="studio-guide-prompt">
            <span>
              {guideNotes.length > 0
                ? 'As notas de referência estão disponíveis. O contorno vocal ainda não foi analisado.'
                : 'Analise a voz para visualizar o contorno e as notas da referência.'}
            </span>
          </div>
        )
      )}
      {panel === 'guide' && (
        <ReferenceVocalForm
          busy={extracting}
          hasSequence={detail.note_sequence !== null}
          onPrepare={prepare}
          onClose={() => setPanel(null)}
        />
      )}
      {extractError && (
        <p className="studio-message studio-message--error" role="alert">
          {extractError}
        </p>
      )}
    </>
  )

  if (!trajectory) return <section className="studio-workspace">{notice}</section>

  return (
    <>
      <SongSession
        detail={detail}
        guideNotes={guideNotes}
        guideSamples={guideSamples}
        guideStatus={guideStatus}
        notice={notice}
        analysisAction={
          <button
            className="studio-action"
            type="button"
            disabled={extracting}
            aria-expanded={panel === 'guide'}
            onClick={() => setPanel(panel === 'guide' ? null : 'guide')}
          >
            {guideSamples.length ? 'Reanalisar voz' : 'Analisar voz'}
          </button>
        }
        onUpdated={onUpdated}
      />
      <div className="studio-secondary">
        <button
          className="studio-action studio-action--minimal"
          type="button"
          aria-expanded={panel === 'details'}
          onClick={() => setPanel(panel === 'details' ? null : 'details')}
        >
          <StudioIcon name="chevron" size={16} /> Detalhes da referência
        </button>
      </div>
      {panel === 'details' && (
        <ReferenceDetail
          detail={detail}
          onUpdated={onUpdated}
          onDeleted={() => onDeleted(detail.id)}
        />
      )}
    </>
  )
}

interface SongSessionProps extends Pick<SongStudioProps, 'detail' | 'onUpdated'> {
  guideNotes: readonly PianoRollNote[]
  guideSamples: readonly PianoRollPitchSample[]
  guideStatus: string
  notice: ReactNode
  analysisAction: ReactNode
}

function SongSession({
  detail,
  guideNotes,
  guideSamples,
  guideStatus,
  notice,
  analysisAction,
  onUpdated,
}: SongSessionProps) {
  const [initialPosition] = useState(() =>
    firstPhraseTime(guideNotes, buildPitchSegments(guideSamples), detail.duration_seconds),
  )
  const session = useSongSession(
    referenceAudioUrl(detail.id),
    detail.duration_seconds,
    initialPosition,
  )
  const history = useTakeHistory(detail.id)
  const [loadedTakeId, setLoadedTakeId] = useState<string | null>(null)
  const [savedTakeVersion, setSavedTakeVersion] = useState<number | null>(null)
  const [comparison, setComparison] = useState<ComparisonTake[] | null>(null)
  const [evolution, setEvolution] = useState<PracticeEvolution | null>(null)
  const [evolutionLoading, setEvolutionLoading] = useState(false)
  const [evolutionError, setEvolutionError] = useState('')
  const evolutionRequest = useRef(0)
  const clientToken = useRef<string | null>(null)
  const [settings, setSettings] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = detail.note_sequence?.notes.find((note) => note.id === selectedId) ?? null
  const playing = session.phase === 'playing'
  const loading = session.phase === 'loading'
  const opening = session.microphone === 'opening'
  const capturing = session.microphoneActive
  const capturedPitch = !session.take.isEmpty()
  const reviewing = session.reviewing
  const pausedTake = capturedPitch && !capturing && !reviewing
  const canOpenSettings = (!opening && capturing) || capturedPitch
  const alreadySaved = savedTakeVersion !== null && savedTakeVersion === session.takeVersion
  const canSave = capturedPitch && !capturing && !session.draining && !alreadySaved
  const singLabel = opening
    ? 'Cancelar ativação'
    : capturing
      ? 'Finalizar execução'
      : reviewing
        ? 'Nova execução'
        : pausedTake
          ? 'Retomar captura'
          : 'Cantar junto'

  useEffect(() => {
    clientToken.current = null
  }, [session.takeVersion])

  function toggleCapture() {
    setSettings(false)
    if (opening) session.toggleMicrophone()
    else if (capturing) session.finishCapture()
    else if (reviewing) startNewTake()
    else session.toggleMicrophone()
  }

  function discardTake() {
    setLoadedTakeId(null)
    setSavedTakeVersion(null)
    history.resetSaveStatus()
    session.discardTake()
  }

  function startNewTake() {
    setLoadedTakeId(null)
    setSavedTakeVersion(null)
    history.resetSaveStatus()
    session.startNewTake()
  }

  async function saveTake(name: string) {
    if (!canSave || history.saving) return false
    const version = session.takeVersion
    const token = clientToken.current ?? createClientToken()
    clientToken.current = token
    const range = singlePracticeRange(session.practiceRanges)
    const detail = await history.save({
      name,
      passes: livePassesToTake(session.take.snapshot()),
      clientToken: token,
      practiceStartSeconds: range?.startSeconds ?? null,
      practiceEndSeconds: range?.endSeconds ?? null,
    })
    if (!detail) return false
    setSavedTakeVersion(version)
    setLoadedTakeId(null)
    return true
  }

  async function openTake(takeId: string) {
    const detail = await history.open(takeId)
    if (!detail) return
    session.loadTake(takePassesToLive(detail), practiceRangeOf(detail))
    setLoadedTakeId(detail.id)
    setSavedTakeVersion(session.take.version())
    setComparison(null)
    closeEvolution()
    history.resetSaveStatus()
  }

  async function loadEvolution(region: PracticeRegion) {
    const request = ++evolutionRequest.current
    setEvolutionLoading(true)
    setEvolutionError('')
    setEvolution(null)
    try {
      const matching = equivalentPracticeTakes(history.takes, region)
      const details = await Promise.all(
        matching.map((take) => getReferenceTake(detail.id, take.id)),
      )
      if (request !== evolutionRequest.current) return
      setEvolution(buildPracticeEvolution(details, guideNotes, region, { bpm: detail.bpm }))
    } catch (failure) {
      if (request === evolutionRequest.current) setEvolutionError(errorMessage(failure))
    } finally {
      if (request === evolutionRequest.current) setEvolutionLoading(false)
    }
  }

  function closeEvolution() {
    evolutionRequest.current++
    setEvolution(null)
    setEvolutionError('')
    setEvolutionLoading(false)
  }

  async function deleteTake(takeId: string) {
    const wasLoaded = loadedTakeId === takeId
    const wasSaved = history.savedId === takeId
    const removed = await history.remove(takeId)
    if (!removed) return
    if (wasLoaded) {
      session.clearTake()
      setLoadedTakeId(null)
      setSavedTakeVersion(null)
      history.resetSaveStatus()
    } else if (wasSaved) {
      setSavedTakeVersion(null)
    }
    if (comparison?.some((item) => item.id === takeId)) setComparison(null)
  }

  async function compareTakes(pair: readonly [string, string]) {
    const details = await history.compare(pair)
    if (!details) return
    setComparison(buildComparisonTakes(details))
  }

  return (
    <section className="studio-workspace" aria-label="Editor da voz de referência">
      <div className="studio-transport">
        <div className="studio-transport__playback">
          <button
            className="studio-action studio-action--primary studio-transport__play"
            type="button"
            onClick={() => (playing || loading ? session.pause() : void session.play())}
          >
            <StudioIcon name={playing || loading ? 'pause' : 'play'} />
            <span>{playing ? 'Pausar' : loading ? 'Cancelar' : 'Reproduzir'}</span>
          </button>
          <button
            className="studio-icon-button"
            type="button"
            onClick={session.stop}
            title="Encerrar e voltar ao início"
            aria-label="Encerrar e voltar ao início"
          >
            <StudioIcon name="stop" size={17} />
          </button>
          <div className="studio-transport__time" aria-label="Tempo de reprodução">
            <strong>{formatStudioTime(session.previewPosition ?? session.position, true)}</strong>
            <span>/</span>
            <span>{formatStudioTime(session.duration)}</span>
          </div>
        </div>
        <div className="studio-transport__inputs">
          <label className="studio-volume" title="Volume da referência">
            <StudioIcon name="volume" size={17} />
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={session.volume}
              onChange={(event) => session.changeVolume(Number(event.currentTarget.value))}
              aria-label="Volume da referência"
              aria-valuetext={Math.round(session.volume * 100) + ' por cento'}
            />
          </label>
          {analysisAction}
          <button
            className="studio-action studio-go-sing"
            type="button"
            aria-pressed={capturing}
            onClick={toggleCapture}
          >
            <StudioIcon name="mic" size={16} />
            {singLabel}
          </button>
          {reviewing && (
            <button
              className="studio-icon-button"
              type="button"
              title="Descartar execução"
              aria-label="Descartar execução"
              onClick={discardTake}
            >
              <StudioIcon name="trash" size={16} />
            </button>
          )}
          {canOpenSettings && (
            <button
              className="studio-icon-button"
              type="button"
              title="Ajustes do microfone"
              aria-label="Ajustes do microfone"
              aria-expanded={settings}
              onClick={() => setSettings(!settings)}
            >
              <StudioIcon name="controls" />
            </button>
          )}
        </div>
      </div>

      {session.practice && session.excerpt && (
        <p className="studio-message studio-practice-status" role="status">
          Praticando {formatStudioTime(session.excerpt.start, true)} –{' '}
          {formatStudioTime(session.excerpt.end, true)} ·{' '}
          {session.excerpt.repeat ? 'repetição automática' : 'uma passagem'}. Use pausar/retomar no
          transporte e encerre no painel de prática.
        </p>
      )}

      {reviewing && (
        <p className="studio-message studio-review-status" role="status">
          Execução finalizada e preservada apenas em memória. Navegue pelo piano roll e arraste
          sobre a grade para revisar um trecho; o microfone já foi liberado.
        </p>
      )}

      {canOpenSettings && settings && (
        <div className="studio-settings">
          <label className="field">
            <span>Compensação adicional do microfone (ms)</span>
            <input
              type="number"
              min={-250}
              max={500}
              step={5}
              value={session.latencyMs}
              disabled={playing || loading}
              onChange={(event) =>
                session.setLatencyMs(
                  Math.max(-250, Math.min(500, event.currentTarget.valueAsNumber || 0)),
                )
              }
            />
          </label>
          <p>
            Use fones para evitar que a música entre no microfone. Com a faixa pausada, aumente a
            compensação se a sua curva aparecer atrasada.
          </p>
          <button
            className="studio-action"
            type="button"
            onClick={discardTake}
            disabled={playing || loading || session.draining || session.take.isEmpty()}
          >
            <StudioIcon name="reset" size={16} /> Descartar execução
          </button>
        </div>
      )}
      {loading && (
        <p className="studio-message" role="status">
          Carregando áudio da referência…
        </p>
      )}
      {session.playbackError && (
        <p className="studio-message studio-message--error" role="alert">
          {session.playbackError}
        </p>
      )}
      {session.microphoneError && (
        <p className="studio-message studio-message--error" role="alert">
          {session.microphoneError}
        </p>
      )}
      {notice}

      <StudioRoll
        session={session}
        guideNotes={guideNotes}
        guideSamples={guideSamples}
        bpm={detail.bpm}
        comparison={comparison ?? []}
        onEndComparison={() => setComparison(null)}
        practice={{
          takes: history.takes,
          evolution,
          evolutionLoading,
          evolutionError,
          onLoadEvolution: (region) => void loadEvolution(region),
          onCloseEvolution: closeEvolution,
        }}
        aside={
          <TakeHistory
            takes={history.takes}
            listState={history.listState}
            listError={history.listError}
            onReload={history.reload}
            canSave={canSave}
            saving={history.saving}
            saved={!canSave && history.savedId !== null}
            saveError={history.saveError}
            onSave={saveTake}
            loadedTakeId={loadedTakeId}
            openingId={history.openingId}
            openError={history.openError}
            onOpen={(takeId) => void openTake(takeId)}
            deletingId={history.deletingId}
            deleteError={history.deleteError}
            onDelete={(takeId) => void deleteTake(takeId)}
            comparing={history.comparing}
            comparisonError={history.comparisonError}
            comparisonActive={comparison !== null}
            onCompare={(pair) => void compareTakes(pair)}
            onClearComparison={() => setComparison(null)}
          />
        }
        editor={{
          selectedId: selected?.id ?? null,
          onSelect: setSelectedId,
          inspector: (reading, time, inspecting) => (
            <ReferenceNoteInspector
              key={selected?.id ?? 'no-note'}
              trackId={detail.id}
              note={selected}
              emptyReading={guideSamples.length ? 'Sem pitch neste instante.' : guideStatus}
              reading={reading}
              time={time}
              inspecting={inspecting}
              duration={session.duration}
              loading={loading}
              onAudition={(excerpt) => void session.play(excerpt)}
              onUpdated={onUpdated}
            />
          ),
        }}
      />
    </section>
  )
}
