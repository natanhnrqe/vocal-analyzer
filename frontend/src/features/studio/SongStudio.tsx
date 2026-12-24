import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  cancelReferenceProcessing,
  extractReferenceNotes,
  extractReferencePitchTrajectory,
  getReference,
  getReferencePitchTrajectory,
  getReferenceStatus,
  getReferenceTake,
  referenceAudioUrl,
  type ReferenceVocalSource,
} from '../../services/api/references'
import { ApiError, isApiAbort } from '../../services/api/client'
import type { ReferencePitchTrajectory, ReferenceTrackDetail } from '../../types/reference'
import { errorMessage } from '../../utils/errors'
import { ReferenceDetail } from '../library/ReferenceDetail'
import { ReferenceNoteInspector } from '../library/ReferenceNoteInspector'
import {
  buildPitchSegments,
  type PianoRollNote,
  type PianoRollPitchSample,
} from '../library/pianoRollModel'
import {
  applyStatusResponse,
  elapsedSecondsSince,
  formatElapsedSeconds,
  initialStatusView,
  isProcessingActive,
  progressDescription,
  type StatusViewState,
} from '../library/processingState'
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
const STATUS_POLL_MS = 1000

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
  const [statusView, setStatusView] = useState<StatusViewState>(() =>
    initialStatusView(detail.processing_status, detail.updated_at),
  )
  const statusViewRef = useRef(statusView)
  const statusTokenRef = useRef(0)
  const cancelRequestedRef = useRef(false)
  const [cancelling, setCancelling] = useState(false)
  const [analysisStartedAt, setAnalysisStartedAt] = useState<number | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const mountedRef = useRef(true)
  const actionControllerRef = useRef<AbortController | null>(null)
  const cancelControllerRef = useRef<AbortController | null>(null)
  const key = [detail.id, detail.note_sequence?.created_at, trajectoryRequest].join(':')
  const processingActive = extracting || isProcessingActive(detail.processing_status)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      actionControllerRef.current?.abort()
      cancelControllerRef.current?.abort()
    }
  }, [])

  function commitStatus(token: number, result: Parameters<typeof applyStatusResponse>[2]) {
    const current = statusViewRef.current
    const next = applyStatusResponse(current, token, result)
    if (next === current) return
    statusViewRef.current = next
    setStatusView(next)
  }

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    void getReferencePitchTrajectory(detail.id, { signal: controller.signal }).then(
      (result) => {
        if (active) setTrajectory({ key, samples: pitchSamples(result) })
      },
      (failure: unknown) => {
        if (!active || isApiAbort(failure)) return
        setTrajectory({ key, samples: NO_SAMPLES, error: errorMessage(failure) })
      },
    )
    return () => {
      active = false
      controller.abort()
    }
  }, [detail.id, key])

  useEffect(() => {
    if (!processingActive) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [processingActive])

  useEffect(() => {
    if (!processingActive) return
    let active = true
    const controller = new AbortController()
    let timer: number | undefined
    const detailStatus = detail.processing_status

    const refreshDetail = () => {
      void getReference(detail.id, { signal: controller.signal }).then(
        (updated) => {
          if (active) onUpdated(updated)
        },
        () => {
          // O próximo ciclo tenta novamente se o estado persistido continuar diferente.
        },
      )
    }

    const poll = async () => {
      const token = ++statusTokenRef.current
      try {
        const result = await getReferenceStatus(detail.id, { signal: controller.signal })
        if (!active) return
        const regressedDuringCancel =
          cancelRequestedRef.current &&
          result.processing_status === 'processing' &&
          !result.progress?.cancel_requested
        if (!regressedDuringCancel) {
          commitStatus(token, result)
          if (result.processing_status !== detailStatus) refreshDetail()
        }
      } catch (failure) {
        if (!active || isApiAbort(failure)) return
      }
      if (active) {
        timer = window.setTimeout(() => {
          void poll()
        }, STATUS_POLL_MS)
      }
    }

    void poll()
    return () => {
      active = false
      controller.abort()
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [detail.id, detail.processing_status, processingActive, onUpdated])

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

  async function refreshDetailAfterCancellation(controller: AbortController) {
    try {
      const updated = await getReference(detail.id, { signal: controller.signal })
      if (mountedRef.current) onUpdated(updated)
    } catch {
      // O polling/recarregamento seguinte reconcilia o estado persistido.
    }
  }

  async function prepare(
    source: ReferenceVocalSource,
    vocal: File | undefined,
    replaceNotes: boolean,
  ) {
    if (processingActive) return
    const controller = new AbortController()
    actionControllerRef.current = controller
    cancelRequestedRef.current = false
    setExtracting(true)
    setExtractError('')
    setAnalysisStartedAt(Date.now())
    setNowMs(Date.now())
    const fresh = initialStatusView(detail.processing_status, detail.updated_at)
    fresh.sequence = statusTokenRef.current
    statusViewRef.current = fresh
    setStatusView(fresh)
    try {
      if (detail.note_sequence && !replaceNotes) {
        const result = await extractReferencePitchTrajectory(detail.id, source, vocal, {
          signal: controller.signal,
        })
        if (!mountedRef.current) return
        setTrajectory({ key, samples: pitchSamples(result) })
      } else {
        const updated = await extractReferenceNotes(detail.id, source, vocal, {
          signal: controller.signal,
        })
        if (!mountedRef.current) return
        onUpdated(updated)
      }
      setPanel(null)
    } catch (failure) {
      if (!mountedRef.current || isApiAbort(failure)) return
      if (failure instanceof ApiError && failure.code === 'reference_extraction_cancelled') {
        setExtractError('')
        setPanel(null)
        await refreshDetailAfterCancellation(controller)
      } else {
        setExtractError(errorMessage(failure))
      }
    } finally {
      if (actionControllerRef.current === controller) {
        actionControllerRef.current = null
      }
      if (mountedRef.current) {
        setExtracting(false)
        setAnalysisStartedAt(null)
      }
    }
  }

  const canCancel =
    processingActive &&
    (isProcessingActive(statusView.processingStatus) || statusView.progress !== null)

  async function cancelAnalysis() {
    const isCancelling =
      cancelling ||
      statusView.processingStatus === 'cancelling' ||
      Boolean(statusView.progress?.cancel_requested)
    if (!canCancel || isCancelling) return
    cancelRequestedRef.current = true
    setCancelling(true)
    setExtractError('')
    const controller = new AbortController()
    cancelControllerRef.current = controller
    const token = ++statusTokenRef.current
    try {
      const result = await cancelReferenceProcessing(detail.id, { signal: controller.signal })
      if (!mountedRef.current) return
      commitStatus(token, result)
    } catch (failure) {
      if (mountedRef.current && !isApiAbort(failure)) {
        cancelRequestedRef.current = false
        setExtractError(errorMessage(failure))
      }
    } finally {
      if (cancelControllerRef.current === controller) {
        cancelControllerRef.current = null
      }
      if (mountedRef.current) setCancelling(false)
    }
  }

  const cancellingNow =
    cancelling ||
    statusView.processingStatus === 'cancelling' ||
    Boolean(statusView.progress?.cancel_requested)
  const elapsedStart =
    statusView.progress?.started_at ??
    (analysisStartedAt !== null ? new Date(analysisStartedAt).toISOString() : detail.updated_at)
  const elapsedSeconds = elapsedSecondsSince(elapsedStart, nowMs)
  const progressLine = processingActive
    ? progressDescription(statusView.progress) || 'Aguardando o início da análise'
    : ''

  const processingNotice = processingActive && (
    <div className="studio-message studio-processing" role="status" aria-live="polite">
      <div className="studio-processing__text">
        <span>{cancellingNow ? 'Cancelando a análise…' : 'Analisando a voz de referência…'}</span>
        <span className="studio-processing__detail">
          {progressLine} · Tempo decorrido: {formatElapsedSeconds(elapsedSeconds)}
        </span>
      </div>
      <button
        className="studio-action"
        type="button"
        onClick={() => void cancelAnalysis()}
        disabled={!canCancel || cancellingNow}
      >
        {cancellingNow ? 'Cancelando…' : 'Cancelar análise'}
      </button>
    </div>
  )

  const notice = (
    <>
      {processingNotice}
      {!processingActive &&
        (!loaded ? (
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
        ))}
      {panel === 'guide' && (
        <ReferenceVocalForm
          busy={processingActive}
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
            disabled={processingActive}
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
    try {
      session.loadTake(takePassesToLive(detail), practiceRangeOf(detail))
    } catch (failure) {
      history.reportOpenError(errorMessage(failure))
      return
    }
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
    try {
      setComparison(buildComparisonTakes(details))
    } catch (failure) {
      history.reportComparisonError(errorMessage(failure))
    }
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
            {session.practice && (
              <kbd className="studio-shortcut" title="Atalho Espaço: pausar ou retomar">
                Espaço
              </kbd>
            )}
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
