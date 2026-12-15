import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import {
  MIDI_MAX,
  MIDI_MIN,
  autoPitchRange,
  buildPitchSegments,
  buildPitchStrokes,
  clamp,
  clampViewStart,
  fitPitchWindow,
  midiToNoteLabel,
  pitchWindowCenter,
  robustPitchValues,
  STRONG_CONFIDENCE,
  timeToX,
  trajectoryRangePitches,
  visibleNotes,
  visiblePitchSegments,
  xToTime,
  type PianoRollLayout,
  type PianoRollNote,
  type PianoRollPitchSample,
  type PianoRollPitchSegment,
  type PitchReading,
} from '../library/pianoRollModel'
import {
  assignPitchToNotes,
  editorNoteShapes,
  hitEditorNote,
  readReferencePitch,
} from '../library/referenceBlobs'
import { StudioIcon } from './StudioIcon'
import { analyzeExecutionRegion } from './executionAnalysis'
import {
  EVALUATION_TONE_COLORS,
  evaluateExecutionRegion,
  evaluationTone,
} from './musicalEvaluation'
import { ExecutionReview, type ExecutionSelection } from './ExecutionReview'
import { PracticeEvolutionPanel } from './PracticeEvolutionPanel'
import { PracticePanel } from './PracticePanel'
import { PracticeStatusBar } from './PracticeStatusBar'
import {
  occurrenceRegion,
  occurrenceStep,
  practiceFeedbackAvailability,
  practiceOccurrences,
  type PracticeOccurrence,
} from './practiceNavigation'
import {
  isActivationShortcutTarget,
  isEditableShortcutTarget,
  practiceShortcut,
  type PracticeShortcutAction,
} from './practiceShortcuts'
import {
  consecutiveNoteIds,
  createPracticeConfig,
  practiceExcerpt,
  regionFromNote,
  regionFromNotes,
  samePracticeRegion,
  type PracticeConfig,
  type PracticeRegion,
  type PracticeSource,
} from './practiceModel'
import { equivalentPracticeTakes, type PracticeEvolution } from './practiceEvolution'
import type { VocalTakeSummary } from '../../types/take'
import { TakeComparison } from './TakeComparison'
import {
  analyzeComparison,
  comparisonGaps,
  comparisonRegion,
  type ComparisonTake,
} from './takeComparisonModel'
import {
  contextFor,
  drawStudioOverview,
  drawStudioRoll,
  formatStudioTime,
  type StudioRollDiagnostic,
} from './studioRollCanvas'
import type { useSongSession } from './useSongSession'
import {
  overviewGrabOffset,
  rulerMovement,
  startRulerGesture,
  timeAtPointer,
} from './timelineNavigation'

const PITCH_BOUNDS = { minMidi: MIDI_MIN, maxMidi: MIDI_MAX }
const PITCH_ZOOM = [8, 12, 18, 24, 36, 48]
const TIME_ZOOM = [2, 4, 8, 12, 24, 48, 96]
const frequencyFormat = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
})
const ANALYSIS_REFRESH_MS = 700

/**
 * Avaliações sob demanda usam uma versão amostrada da captura. Durante a
 * reprodução elas não são recalculadas a cada publicação do transporte, e ao
 * pausar/encerrar o valor mais recente é aplicado imediatamente.
 */
function useThrottledTakeVersion(takeVersion: number, live: boolean, intervalMs: number) {
  const latest = useRef(takeVersion)
  const [version, setVersion] = useState(takeVersion)
  useEffect(() => {
    latest.current = takeVersion
  }, [takeVersion])
  useEffect(() => {
    if (!live) return
    const timer = window.setInterval(() => setVersion(latest.current), intervalMs)
    return () => window.clearInterval(timer)
  }, [live, intervalMs])
  // Fora da reprodução a versão exata evita atraso ao pausar ou encerrar.
  return live ? version : takeVersion
}

interface StudioRollProps {
  guideNotes: readonly PianoRollNote[]
  guideSamples: readonly PianoRollPitchSample[]
  bpm?: number | null
  session: ReturnType<typeof useSongSession>
  comparison?: readonly ComparisonTake[]
  onEndComparison?: () => void
  practice?: {
    takes: readonly VocalTakeSummary[]
    evolution: PracticeEvolution | null
    evolutionLoading: boolean
    evolutionError: string
    onLoadEvolution: (region: PracticeRegion) => void
    onCloseEvolution: () => void
  }
  aside?: ReactNode
  editor: {
    selectedId: string | null
    onSelect: (id: string | null) => void
    inspector: (reading: PitchReading | null, time: number, inspecting: boolean) => ReactNode
  }
}

function useMeasuredCanvas() {
  const ref = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const observer = new ResizeObserver(([entry]) => {
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [])
  return { ref, ...size }
}

function timeFromKey(
  event: ReactKeyboardEvent,
  value: number,
  max: number,
  step: number,
): number | null {
  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowUp':
      return value + step
    case 'ArrowLeft':
    case 'ArrowDown':
      return value - step
    case 'PageUp':
      return value + step * 4
    case 'PageDown':
      return value - step * 4
    case 'Home':
      return 0
    case 'End':
      return max
    default:
      return null
  }
}

function pitchExtremes(segments: readonly PianoRollPitchSegment[]): number[] {
  const strong = segments.flatMap((segment) =>
    segment.filter((point) => point.confidence >= STRONG_CONFIDENCE).map((point) => point.pitch),
  )
  const values = robustPitchValues(strong.length >= 6 ? strong : trajectoryRangePitches(segments))
  if (values.length === 0) return []
  let lowest = values[0]
  let highest = values[0]
  for (const value of values) {
    lowest = Math.min(lowest, value)
    highest = Math.max(highest, value)
  }
  return [lowest, highest]
}

function MicrophoneReading({
  reading,
  fallback,
}: {
  reading: PitchReading | null
  fallback: string
}) {
  return (
    <div className="studio-voice studio-voice--mic">
      <span className="studio-voice__label">
        <span className="studio-voice__swatch" aria-hidden="true" />
        Sua voz
      </span>
      <span className="studio-voice__data">
        {reading ? (
          <>
            <strong>{reading.label}</strong>
            <span>{frequencyFormat.format(reading.frequencyHz)} Hz</span>
            <span title="Distância da nota mais próxima em cents">
              {Math.round(reading.cents) > 0 ? '+' : ''}
              {Math.round(reading.cents)} ¢
            </span>
            <span title="Confiança da detecção">{Math.round(reading.confidence * 100)}%</span>
          </>
        ) : (
          <span>{fallback}</span>
        )}
      </span>
    </div>
  )
}

export function StudioRoll({
  guideNotes,
  guideSamples,
  bpm = null,
  session,
  comparison = [],
  onEndComparison,
  practice,
  aside,
  editor,
}: StudioRollProps) {
  const { ref: canvasRef, width, height } = useMeasuredCanvas()
  const { ref: overviewRef, width: overviewWidth, height: overviewHeight } = useMeasuredCanvas()
  const overviewDrag = useRef<number | null>(null)
  const rulerDrag = useRef<{
    pointerId: number
    gesture: ReturnType<typeof startRulerGesture>
    dragging: boolean
  } | null>(null)
  const {
    take,
    takeVersion,
    takeId,
    position,
    previewPosition,
    duration,
    phase,
    microphone,
    microphoneActive,
    reviewing,
    seek,
    excerpt,
  } = session
  const selected = editor.selectedId
    ? guideNotes.find((note) => note.id === editor.selectedId)
    : undefined
  const playing = phase === 'playing'
  const analysisVersion = useThrottledTakeVersion(
    takeVersion,
    playing || session.draining,
    ANALYSIS_REFRESH_MS,
  )
  const [seconds, setSeconds] = useState(8)
  const [requestedStart, setRequestedStart] = useState(position)
  const [follow, setFollow] = useState(false)
  const [pitchZoom, setPitchZoom] = useState(0)
  const [pitchCenter, setPitchCenter] = useState(60)
  const [hoverTime, setHoverTime] = useState<number | null>(null)
  const [heldWindow, setHeldWindow] = useState<number | null>(null)
  const [showReference, setShowReference] = useState(true)
  const [showExecution, setShowExecution] = useState(true)
  const [showDiagnostics, setShowDiagnostics] = useState(true)
  const comparisonKey = comparison.map((item) => item.id).join('|')
  const [comparisonVisibility, setComparisonVisibility] = useState<{
    key: string
    hidden: Record<string, boolean>
  }>(() => ({ key: comparisonKey, hidden: {} }))
  const hiddenComparison = useMemo(
    () => (comparisonVisibility.key === comparisonKey ? comparisonVisibility.hidden : {}),
    [comparisonVisibility, comparisonKey],
  )
  const [selection, setSelection] = useState<(ExecutionSelection & { takeId: number }) | null>(null)
  const selectionDrag = useRef<{
    pointerId: number
    startX: number
    startSeconds: number
    moved: boolean
  } | null>(null)
  const skipClick = useRef(false)
  const [noteRange, setNoteRange] = useState<{ anchorId: string; focusId: string } | null>(null)
  const [diagnosticPick, setDiagnosticPick] = useState<{
    takeId: number
    noteId: string
    region: PracticeRegion
  } | null>(null)
  const [activeOccurrence, setActiveOccurrence] = useState<{
    takeId: number
    id: string
  } | null>(null)
  const [repeatPractice, setRepeatPractice] = useState(false)
  const [adjustedPractice, setAdjustedPractice] = useState<{
    key: string
    config: PracticeConfig
  } | null>(null)
  const [frozenPractice, setFrozenPractice] = useState<{
    takeId: number
    config: PracticeConfig
  } | null>(null)
  const [evolutionOpen, setEvolutionOpen] = useState(false)

  const span = seconds === 0 ? duration : Math.min(seconds, duration)
  // Page ahead near the right edge and keep part of the previous phrase in view.
  const page = span * 0.65
  const followingStart = Math.floor(Math.max(0, position - span * 0.2) / page) * page
  const holding =
    heldWindow !== null &&
    (previewPosition !== null || (position >= heldWindow && position <= heldWindow + span))
  const start = clampViewStart(
    holding ? heldWindow : follow ? followingStart : requestedStart,
    span,
    duration,
  )
  const end = start + span

  const guide = useMemo(() => buildPitchSegments(guideSamples), [guideSamples])
  const assignments = useMemo(() => assignPitchToNotes(guideNotes, guide), [guideNotes, guide])
  const guideBounds = useMemo(
    () => autoPitchRange(guide.length ? [] : guideNotes, trajectoryRangePitches(guide)),
    [guideNotes, guide],
  )
  const contourVersion = span <= 48 || !playing ? takeVersion : Math.ceil(takeVersion / 3)
  const showTake = !take.isEmpty()
  const micSegments = useMemo(
    () => (showExecution && contourVersion !== 0 ? take.segments(start, end) : []),
    [take, contourVersion, start, end, showExecution],
  )
  const selectionWindow = useMemo<ExecutionSelection | null>(() => {
    if (!selection || selection.takeId !== takeId) return null
    const startSeconds = clamp(selection.startSeconds, 0, duration)
    const endSeconds = clamp(selection.endSeconds, 0, duration)
    return endSeconds - startSeconds >= 0.01 ? { startSeconds, endSeconds } : null
  }, [selection, duration, takeId])
  const executionAnalysis = useMemo(
    () =>
      selectionWindow && showTake && analysisVersion > 0
        ? analyzeExecutionRegion(
            take,
            selectionWindow.startSeconds,
            selectionWindow.endSeconds,
            guideSamples,
          )
        : null,
    [take, analysisVersion, selectionWindow, showTake, guideSamples],
  )
  const musicalEvaluation = useMemo(
    () =>
      selectionWindow && showTake && analysisVersion > 0
        ? evaluateExecutionRegion(
            take,
            guideNotes,
            selectionWindow.startSeconds,
            selectionWindow.endSeconds,
            { bpm },
          )
        : null,
    [take, analysisVersion, selectionWindow, showTake, guideNotes, bpm],
  )
  // A prática usa a seleção existente: notas consecutivas, seleção na grade ou
  // uma única nota. Nada é recalculado no playhead.
  const practiceCandidate = useMemo<{
    region: PracticeRegion
    source: PracticeSource
  } | null>(() => {
    if (
      diagnosticPick &&
      diagnosticPick.takeId === takeId &&
      selectionWindow &&
      samePracticeRegion(diagnosticPick.region, selectionWindow)
    ) {
      return { region: diagnosticPick.region, source: 'diagnostic' }
    }
    if (noteRange) {
      const ids = consecutiveNoteIds(guideNotes, noteRange.anchorId, noteRange.focusId)
      const region = ids.length > 1 ? regionFromNotes(guideNotes, ids) : null
      if (region) return { region, source: 'notes' }
    }
    if (selectionWindow) {
      return {
        region: {
          startSeconds: selectionWindow.startSeconds,
          endSeconds: selectionWindow.endSeconds,
        },
        source: 'selection',
      }
    }
    if (selected) return { region: regionFromNote(selected), source: 'note' }
    return null
  }, [diagnosticPick, takeId, selectionWindow, noteRange, guideNotes, selected])
  const practiceCandidateConfig = useMemo(
    () =>
      practiceCandidate
        ? createPracticeConfig(practiceCandidate.region, duration, {
            repeat: repeatPractice,
            source: practiceCandidate.source,
          })
        : null,
    [practiceCandidate, duration, repeatPractice],
  )
  const practiceConfig = useMemo(() => {
    if (session.practice && frozenPractice && frozenPractice.takeId === takeId) {
      return frozenPractice.config
    }
    const key = practiceCandidateConfig
      ? `${practiceCandidateConfig.startSeconds}:${practiceCandidateConfig.endSeconds}`
      : ''
    return practiceCandidateConfig && adjustedPractice && adjustedPractice.key === key
      ? { ...adjustedPractice.config, repeat: repeatPractice }
      : practiceCandidateConfig
  }, [
    session.practice,
    frozenPractice,
    takeId,
    practiceCandidateConfig,
    adjustedPractice,
    repeatPractice,
  ])
  const practiceEvaluation = useMemo(
    () =>
      practiceConfig && showTake && analysisVersion > 0
        ? evaluateExecutionRegion(
            take,
            guideNotes,
            practiceConfig.startSeconds,
            practiceConfig.endSeconds,
            { bpm },
          )
        : null,
    [take, analysisVersion, practiceConfig, showTake, guideNotes, bpm],
  )
  const equivalentAttemptCount = useMemo(
    () =>
      practiceConfig && practice
        ? equivalentPracticeTakes(practice.takes, practiceConfig).length
        : 0,
    [practice, practiceConfig],
  )
  // A navegação usa a avaliação existente, nunca uma nota recalculada no playhead.
  const navigationEvaluation = useMemo(() => {
    if (!showTake || analysisVersion === 0 || playing || session.draining) return null
    const ranges = take.passRanges()
    if (ranges.length === 0) return null
    const startSeconds = Math.min(...ranges.map((range) => range.startSeconds))
    const endSeconds = Math.max(...ranges.map((range) => range.endSeconds))
    if (endSeconds <= startSeconds) return null
    return evaluateExecutionRegion(take, guideNotes, startSeconds, endSeconds, { bpm })
  }, [take, analysisVersion, showTake, playing, session.draining, guideNotes, bpm])
  const occurrences = useMemo(
    () => (navigationEvaluation ? practiceOccurrences(navigationEvaluation) : []),
    [navigationEvaluation],
  )
  const feedbackAvailability = practiceFeedbackAvailability(
    practiceConfig ? practiceEvaluation : (musicalEvaluation ?? navigationEvaluation),
    { hasTake: showTake, referenceAvailable: guideNotes.length > 0 },
  )
  // passRanges é barato e evita memorizar um valor que muda a cada captura.
  const capturePassCount = take.passRanges().length
  // A evolução só aparece quando os dados carregados são do trecho atual.
  const evolutionShown =
    evolutionOpen &&
    practice !== undefined &&
    practice.evolution !== null &&
    practiceConfig !== null &&
    samePracticeRegion(practice.evolution.region, practiceConfig)
  const diagnostics = useMemo<StudioRollDiagnostic[]>(() => {
    if (!showDiagnostics || !musicalEvaluation) return []
    const result: StudioRollDiagnostic[] = []
    for (const note of musicalEvaluation.notes) {
      const midi =
        note.reference?.midi ?? (note.captured ? Math.round(note.captured.medianPitch) : null)
      if (midi === null) continue
      const startSeconds = note.reference?.startSeconds ?? note.captured?.startSeconds
      const endSeconds = note.reference?.endSeconds ?? note.captured?.endSeconds
      if (startSeconds === undefined || endSeconds === undefined) continue
      result.push({
        startSeconds,
        endSeconds,
        midi,
        color: EVALUATION_TONE_COLORS[evaluationTone(note)],
      })
    }
    return result
  }, [musicalEvaluation, showDiagnostics])
  const micExtremes = useMemo(() => pitchExtremes(micSegments), [micSegments])
  const sharedComparisonRegion = useMemo(() => comparisonRegion(comparison), [comparison])
  // A comparação só existe nos instantes em que as duas execuções têm captura.
  // Uma seleção manual pode estreitar ainda mais essa janela, mas nunca incluir
  // trechos sem correspondência temporal.
  const comparisonWindow = useMemo(() => {
    if (!sharedComparisonRegion) return null
    if (!selectionWindow) return sharedComparisonRegion
    const startSeconds = Math.max(selectionWindow.startSeconds, sharedComparisonRegion.startSeconds)
    const endSeconds = Math.min(selectionWindow.endSeconds, sharedComparisonRegion.endSeconds)
    return endSeconds > startSeconds ? { startSeconds, endSeconds } : null
  }, [selectionWindow, sharedComparisonRegion])
  const comparisonAnalyses = useMemo(
    () =>
      comparisonWindow
        ? analyzeComparison(
            comparison,
            comparisonWindow.startSeconds,
            comparisonWindow.endSeconds,
            guideSamples,
          )
        : [],
    [comparison, comparisonWindow, guideSamples],
  )
  const comparisonEvaluations = useMemo(
    () =>
      comparisonWindow
        ? comparison.map((item) => ({
            id: item.id,
            name: item.name,
            evaluation: evaluateExecutionRegion(
              item.take,
              guideNotes,
              comparisonWindow.startSeconds,
              comparisonWindow.endSeconds,
              { bpm },
            ),
          }))
        : [],
    [comparison, comparisonWindow, guideNotes, bpm],
  )
  const comparisonEntries = useMemo(
    () =>
      comparisonAnalyses.map((entry) => ({
        ...entry,
        evaluation: comparisonEvaluations.find((item) => item.id === entry.id)?.evaluation ?? null,
      })),
    [comparisonAnalyses, comparisonEvaluations],
  )
  const comparisonLayers = useMemo(
    () =>
      comparison
        .filter((item) => !hiddenComparison[item.id])
        .map((item) => ({
          color: item.color,
          segments: item.take.segments(start, end),
          gaps: comparisonGaps(item, start, end),
        })),
    [comparison, hiddenComparison, start, end],
  )
  const localGuideNotes = useMemo(
    () => visibleNotes(guideNotes, start, end),
    [guideNotes, start, end],
  )
  const localGuideExtremes = useMemo(
    () => pitchExtremes(visiblePitchSegments(guide, start, end)),
    [guide, start, end],
  )
  const fit = useMemo(() => {
    const selectedInView = selected && selected.endSeconds >= start && selected.startSeconds <= end
    const localNotes = localGuideExtremes.length
      ? selectedInView
        ? [selected]
        : []
      : localGuideNotes
    if (localNotes.length === 0 && localGuideExtremes.length === 0) return guideBounds
    return autoPitchRange(localNotes, localGuideExtremes)
  }, [localGuideNotes, localGuideExtremes, guideBounds, selected, start, end])
  const range = pitchZoom === 0 ? fit : fitPitchWindow(pitchCenter, pitchZoom, PITCH_BOUNDS)
  const { minMidi, maxMidi } = range
  const gutter = width < 540 ? 52 : 66
  const layout: PianoRollLayout = useMemo(
    () => ({
      left: gutter,
      gutterWidth: gutter,
      top: 32,
      plotWidth: Math.max(1, width - gutter),
      plotHeight: Math.max(1, height - 32),
      plotBottom: height,
      rowHeight: (height - 32) / (maxMidi - minMidi + 1),
      minMidi,
      maxMidi,
      startSeconds: start,
      endSeconds: end,
    }),
    [width, height, gutter, minMidi, maxMidi, start, end],
  )
  const guideStrokes = useMemo(() => buildPitchStrokes(guide, layout), [guide, layout])
  const shapes = useMemo(
    () => editorNoteShapes(localGuideNotes, assignments, layout),
    [assignments, localGuideNotes, layout],
  )
  const selectedId = editor.selectedId
  // Uma ocorrência pertence sempre à execução em que foi selecionada.
  const activeOccurrenceId =
    activeOccurrence && activeOccurrence.takeId === takeId ? activeOccurrence.id : null

  useEffect(() => {
    if (!canvasRef.current || width <= 0 || height <= 32) return
    const ctx = contextFor(canvasRef.current, width, height)
    if (ctx)
      drawStudioRoll(
        ctx,
        width,
        height,
        layout,
        guideStrokes,
        micSegments,
        shapes,
        selectedId,
        { reference: showReference, execution: showExecution, diagnostics: showDiagnostics },
        selectionWindow,
        executionAnalysis?.gaps ?? [],
        comparisonLayers,
        diagnostics,
      )
  }, [
    canvasRef,
    width,
    height,
    layout,
    guideStrokes,
    micSegments,
    shapes,
    selectedId,
    showReference,
    showExecution,
    showDiagnostics,
    selectionWindow,
    executionAnalysis,
    comparisonLayers,
    diagnostics,
  ])

  useEffect(() => {
    if (!overviewRef.current || overviewWidth <= 0 || overviewHeight <= 0) return
    const ctx = contextFor(overviewRef.current, overviewWidth, overviewHeight)
    if (!ctx) return
    drawStudioOverview(
      ctx,
      {
        ...guideBounds,
        left: 0,
        gutterWidth: 0,
        top: 0,
        plotWidth: overviewWidth,
        plotHeight: overviewHeight,
        plotBottom: overviewHeight,
        rowHeight: overviewHeight / (guideBounds.maxMidi - guideBounds.minMidi + 1),
        startSeconds: 0,
        endSeconds: duration,
      },
      guideNotes,
      guide,
    )
  }, [overviewRef, overviewWidth, overviewHeight, duration, guide, guideNotes, guideBounds])

  const displayedPosition = previewPosition ?? position
  const inspected = playing || previewPosition !== null ? null : hoverTime
  const readTime = inspected ?? displayedPosition
  const micReading = showExecution && showTake ? take.at(readTime, playing ? 0.18 : 0.035) : null
  const guideReading = readReferencePitch(guideSamples, readTime, selected?.midi)
  const micStatus =
    microphone === 'opening'
      ? 'Preparando captura…'
      : microphone === 'muted'
        ? 'Microfone sem sinal'
        : session.draining
          ? 'Finalizando captura…'
          : reviewing
            ? 'Execução finalizada · revisão'
            : playing
              ? 'Capturando'
              : phase === 'paused' && showTake
                ? 'Captura pausada'
                : 'Microfone pronto'
  const micOutside =
    showExecution &&
    micExtremes.length > 0 &&
    (micExtremes[0] < minMidi || micExtremes[1] > maxMidi)

  function fitVoices() {
    const fitted = {
      minMidi: Math.max(MIDI_MIN, Math.min(fit.minMidi, Math.floor(micExtremes[0]) - 2)),
      maxMidi: Math.min(MIDI_MAX, Math.max(fit.maxMidi, Math.ceil(micExtremes[1]) + 2)),
    }
    setPitchCenter(pitchWindowCenter(fitted))
    setPitchZoom(fitted.maxMidi - fitted.minMidi + 1)
  }

  function changeTimeZoom(value: number) {
    setHoverTime(null)
    setHeldWindow(null)
    const nextSpan = value === 0 ? duration : Math.min(value, duration)
    if (!follow) {
      const anchor = selected ? (selected.startSeconds + selected.endSeconds) / 2 : position
      const visible = anchor >= start && anchor <= end
      const fraction = visible ? clamp((anchor - start) / span, 0.15, 0.85) : 0.5
      setRequestedStart(
        clampViewStart(
          (visible ? anchor : start + span / 2) - nextSpan * fraction,
          nextSpan,
          duration,
        ),
      )
    }
    setSeconds(value)
  }

  function pan(next: number) {
    setHoverTime(null)
    setHeldWindow(null)
    setFollow(false)
    setRequestedStart(clampViewStart(next, span, duration))
  }

  function restartFollowing() {
    setHeldWindow(null)
    if (follow) setRequestedStart(start)
    setFollow(!follow)
  }

  function plotPoint(event: MouseEvent<HTMLCanvasElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - bounds.left
    return { x, y: event.clientY - bounds.top }
  }

  function clearOccurrenceSelection() {
    setDiagnosticPick(null)
    setActiveOccurrence(null)
  }

  function selectExecution() {
    const ranges = take.passRanges()
    if (ranges.length === 0) return
    setNoteRange(null)
    clearOccurrenceSelection()
    setSelection({
      startSeconds: Math.min(...ranges.map((range) => range.startSeconds)),
      endSeconds: Math.max(...ranges.map((range) => range.endSeconds)),
      takeId,
    })
  }

  function focusOccurrence(occurrence: PracticeOccurrence) {
    const region = occurrenceRegion(occurrence)
    setNoteRange(null)
    setActiveOccurrence({ takeId, id: occurrence.id })
    setDiagnosticPick({ takeId, noteId: occurrence.noteId, region })
    setSelection({ ...region, takeId })
    editor.onSelect(occurrence.noteId)
    if (occurrence.startSeconds < start || occurrence.endSeconds > end) {
      pan(occurrence.startSeconds - span * 0.2)
    }
    if (
      pitchZoom > 0 &&
      occurrence.midi !== null &&
      (occurrence.midi < minMidi || occurrence.midi > maxMidi)
    ) {
      setPitchCenter(occurrence.midi)
    }
    setEvolutionOpen(false)
    if (practice) practice.onCloseEvolution()
  }

  function navigateOccurrence(direction: -1 | 1) {
    const result = occurrenceStep(occurrences, activeOccurrenceId, direction)
    if (result) focusOccurrence(result.occurrence)
  }

  function practiceOccurrence(occurrence: PracticeOccurrence) {
    focusOccurrence(occurrence)
    const config = createPracticeConfig(occurrenceRegion(occurrence), duration, {
      repeat: repeatPractice,
      source: 'diagnostic',
    })
    if (config) startPractice(config)
  }

  function startPractice(config: PracticeConfig) {
    setFrozenPractice({ takeId, config })
    setRepeatPractice(config.repeat)
    setEvolutionOpen(false)
    if (practice) practice.onCloseEvolution()
    void session.startPractice(practiceExcerpt(config))
  }

  function changePracticeConfig(config: PracticeConfig) {
    setRepeatPractice(config.repeat)
    setAdjustedPractice({
      key: `${config.startSeconds}:${config.endSeconds}`,
      config,
    })
    setEvolutionOpen(false)
    if (practice) practice.onCloseEvolution()
  }

  function endPractice() {
    setFrozenPractice(null)
    session.endPractice()
    setEvolutionOpen(false)
    if (practice) practice.onCloseEvolution()
  }

  function toggleEvolution() {
    if (!practiceConfig || !practice) return
    if (evolutionShown) {
      setEvolutionOpen(false)
      practice.onCloseEvolution()
      return
    }
    setEvolutionOpen(true)
    practice.onLoadEvolution(practiceConfig)
  }

  function runPracticeShortcut(event: globalThis.KeyboardEvent) {
    const action: PracticeShortcutAction | null = practiceShortcut(event, {
      editable: isEditableShortcutTarget(event.target),
      activationControl: isActivationShortcutTarget(event.target),
      configured: practiceConfig !== null,
      active: session.practice,
      hasOccurrences: occurrences.length > 0,
    })
    if (!action) return
    event.preventDefault()
    switch (action) {
      case 'start':
      case 'restart':
        if (practiceConfig) startPractice(practiceConfig)
        break
      case 'togglePlayback':
        if (playing || phase === 'loading') session.pause()
        else void session.play()
        break
      case 'end':
        endPractice()
        break
      case 'toggleRepeat': {
        if (!practiceConfig) break
        const next = { ...practiceConfig, repeat: !practiceConfig.repeat }
        changePracticeConfig(next)
        if (session.practice) startPractice(next)
        break
      }
      case 'previousOccurrence':
        navigateOccurrence(-1)
        break
      case 'nextOccurrence':
        navigateOccurrence(1)
        break
    }
  }

  const shortcutRef = useRef(runPracticeShortcut)
  shortcutRef.current = runPracticeShortcut
  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent) {
      shortcutRef.current(event)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  function beginSelection(event: PointerEvent<HTMLCanvasElement>) {
    if (!event.isPrimary || event.button !== 0) return
    const point = plotPoint(event)
    if (point.x < gutter || point.y < layout.top) return
    clearOccurrenceSelection()
    skipClick.current = false
    selectionDrag.current = {
      pointerId: event.pointerId,
      startX: point.x,
      startSeconds: xToTime(point.x, layout),
      moved: false,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function moveSelection(event: PointerEvent<HTMLCanvasElement>) {
    const drag = selectionDrag.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const point = plotPoint(event)
    if (!drag.moved && Math.abs(point.x - drag.startX) < 4) return
    drag.moved = true
    setNoteRange(null)
    clearOccurrenceSelection()
    setHoverTime(null)
    const seconds = clamp(xToTime(point.x, layout), 0, duration)
    setSelection({
      startSeconds: Math.min(drag.startSeconds, seconds),
      endSeconds: Math.max(drag.startSeconds, seconds),
      takeId,
    })
  }

  function finishSelection(event: PointerEvent<HTMLCanvasElement>) {
    const drag = selectionDrag.current
    if (!drag || drag.pointerId !== event.pointerId) return
    selectionDrag.current = null
    if (drag.moved) skipClick.current = true
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId)
  }

  function selectAdjacentNote(direction: number, extend = false) {
    const index = guideNotes.findIndex((note) => note.id === selectedId)
    const atPlayhead = guideNotes.findIndex((note) => note.endSeconds >= position)
    const next =
      index >= 0 ? index + direction : atPlayhead < 0 ? guideNotes.length - 1 : atPlayhead
    const note = guideNotes[clamp(next, 0, guideNotes.length - 1)]
    if (!note) return
    if (extend && selectedId) {
      setNoteRange({ anchorId: noteRange?.anchorId ?? selectedId, focusId: note.id })
    } else {
      setNoteRange(null)
    }
    clearOccurrenceSelection()
    if (note.startSeconds < start || note.startSeconds > end) pan(note.startSeconds - span * 0.22)
    if (pitchZoom && (note.midi < minMidi || note.midi > maxMidi)) setPitchCenter(note.midi)
    editor.onSelect(note.id)
  }

  function seekFromEditor(seconds: number) {
    setHoverTime(null)
    setHeldWindow(null)
    if (!follow && (seconds < start || seconds > end)) pan(seconds - span * 0.2)
    seek(seconds)
  }

  function pressRuler(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return
    const bounds = event.currentTarget.getBoundingClientRect()
    rulerDrag.current = {
      pointerId: event.pointerId,
      gesture: startRulerGesture(
        { left: bounds.left, width: bounds.width, start, end },
        event.clientX,
        position,
      ),
      dragging: false,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function moveRuler(event: PointerEvent<HTMLDivElement>) {
    const drag = rulerDrag.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const { crossedThreshold, time } = rulerMovement(drag.gesture, event.clientX)
    if (drag.dragging) session.previewScrub(time)
    else if (crossedThreshold) {
      drag.dragging = true
      setHoverTime(null)
      setHeldWindow(drag.gesture.window.start)
      session.beginScrub(time)
    }
  }

  function finishRuler(event: PointerEvent<HTMLDivElement>, cancel = false) {
    const drag = rulerDrag.current
    if (!drag || drag.pointerId !== event.pointerId) return
    rulerDrag.current = null
    if (drag.dragging) {
      if (!cancel) session.previewScrub(rulerMovement(drag.gesture, event.clientX).time)
      session.finishScrub(cancel)
    } else if (!cancel) {
      seekFromEditor(timeAtPointer(drag.gesture.window, event.clientX))
    }
  }

  function overviewTime(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    return timeAtPointer(
      { left: bounds.left, width: bounds.width, start: 0, end: duration },
      event.clientX,
    )
  }

  const practiceDetail =
    session.practice && excerpt
      ? `Trecho ${formatStudioTime(excerpt.start, true)} – ${formatStudioTime(excerpt.end, true)} · ${
          excerpt.repeat ? 'repetição automática' : 'uma passagem'
        } · velocidade 1,0×`
      : reviewing && session.practiceRanges.length === 1
        ? `Trecho praticado ${formatStudioTime(
            session.practiceRanges[0].startSeconds,
            true,
          )} – ${formatStudioTime(session.practiceRanges[0].endSeconds, true)}`
        : reviewing
          ? 'A execução permanece em memória para revisão.'
          : practiceConfig
            ? `Trecho ${formatStudioTime(practiceConfig.startSeconds, true)} – ${formatStudioTime(
                practiceConfig.endSeconds,
                true,
              )} · aguardando início`
            : null
  const practiceHint = reviewing
    ? 'Revise no piano roll, salve explicitamente em Execuções salvas ou descarte a execução. Nada é salvo automaticamente.'
    : practiceConfig && !session.practice
      ? 'Use Iniciar prática no painel, ou P. O microfone é opcional e a velocidade permanece em 1,0×.'
      : null
  const x = timeToX(displayedPosition, layout)
  const excerptStart = excerpt && Math.max(excerpt.start, start)
  const excerptEnd = excerpt && Math.min(excerpt.end, end)
  const displayedZoom = seconds >= duration ? 0 : seconds
  return (
    <div className="studio-roll-frame studio-roll-frame--editor">
      <div className="studio-roll-main">
        <PracticeStatusBar
          status={{
            configured: practiceConfig !== null,
            active: session.practice,
            phase,
            microphone,
            microphoneActive,
            draining: session.draining,
            reviewing,
            practiced: session.practiceRanges.length > 0,
            hasTake: showTake,
            passCount: capturePassCount,
            feedback: feedbackAvailability,
          }}
          detail={practiceDetail}
          hint={practiceHint}
        />
        <div className="studio-roll-tools">
          <div className="studio-voices">
            <span className="reference-editor__curve-label">Voz de referência</span>
            {(microphoneActive || showTake) && (
              <>
                <span className="studio-microphone-status" role="status">
                  {micStatus}
                </span>
                {microphone !== 'opening' && showExecution && (
                  <MicrophoneReading
                    reading={micReading?.pitch ?? null}
                    fallback={microphone === 'muted' ? 'Microfone sem sinal' : 'Sem pitch'}
                  />
                )}
                {micOutside && (
                  <button
                    className="studio-action studio-fit-voices"
                    type="button"
                    onClick={fitVoices}
                  >
                    Enquadrar vozes
                  </button>
                )}
              </>
            )}
          </div>
          <div className="studio-layers" aria-label="Camadas visíveis no piano roll">
            <button
              className="studio-layer-toggle"
              type="button"
              aria-pressed={showReference}
              onClick={() => setShowReference((value) => !value)}
            >
              <span
                className="studio-layer-toggle__swatch studio-layer-toggle__swatch--reference"
                aria-hidden="true"
              />
              Referência
            </button>
            <button
              className="studio-layer-toggle"
              type="button"
              aria-pressed={showExecution}
              onClick={() => setShowExecution((value) => !value)}
            >
              <span
                className="studio-layer-toggle__swatch studio-layer-toggle__swatch--execution"
                aria-hidden="true"
              />
              Execução
            </button>
            <button
              className="studio-layer-toggle"
              type="button"
              aria-pressed={showDiagnostics}
              title={
                musicalEvaluation
                  ? 'Exibir ou ocultar as marcas de diagnóstico da seleção'
                  : 'Selecione um trecho da execução para ver o diagnóstico'
              }
              disabled={!musicalEvaluation}
              onClick={() => setShowDiagnostics((value) => !value)}
            >
              <span
                className="studio-layer-toggle__swatch studio-layer-toggle__swatch--diagnostic"
                aria-hidden="true"
              />
              Diagnóstico
            </button>
            {comparison.map((item, index) => {
              const visible = !hiddenComparison[item.id]
              return (
                <button
                  key={item.id}
                  className="studio-layer-toggle"
                  type="button"
                  title={item.name}
                  aria-pressed={visible}
                  onClick={() =>
                    setComparisonVisibility((current) => {
                      const hidden = current.key === comparisonKey ? current.hidden : {}
                      return {
                        key: comparisonKey,
                        hidden: { ...hidden, [item.id]: visible },
                      }
                    })
                  }
                >
                  <span
                    className="studio-layer-toggle__swatch"
                    style={{ background: item.color }}
                    aria-hidden="true"
                  />
                  {`Execução ${String.fromCharCode(65 + index)}`}
                </button>
              )
            })}
          </div>
          <div className="studio-zoom" aria-label="Zoom do piano roll">
            <label>
              <span>Tempo</span>
              <select
                value={displayedZoom}
                onChange={(event) => changeTimeZoom(Number(event.currentTarget.value))}
              >
                {TIME_ZOOM.filter((option) => option < duration).map((option) => (
                  <option key={option} value={option}>
                    {option} s
                  </option>
                ))}
                <option value={0}>Música inteira</option>
              </select>
            </label>
            <label>
              <span>Altura</span>
              <select
                value={pitchZoom}
                onChange={(event) => {
                  setPitchCenter(selected?.midi ?? pitchWindowCenter(range))
                  setPitchZoom(Number(event.currentTarget.value))
                }}
              >
                <option value={0}>Automática</option>
                {pitchZoom > 0 && !PITCH_ZOOM.includes(pitchZoom) && (
                  <option value={pitchZoom}>{pitchZoom} semitons</option>
                )}
                {PITCH_ZOOM.map((option) => (
                  <option key={option} value={option}>
                    {option} semitons
                  </option>
                ))}
              </select>
            </label>
            {pitchZoom > 0 && (
              <div className="studio-zoom-pan">
                <button
                  className="studio-icon-button"
                  type="button"
                  title="Subir faixa de notas"
                  aria-label="Subir faixa de notas"
                  onClick={() =>
                    setPitchCenter(
                      clamp(
                        pitchWindowCenter(range) + 3,
                        MIDI_MIN + (pitchZoom - 1) / 2,
                        MIDI_MAX - (pitchZoom - 1) / 2,
                      ),
                    )
                  }
                >
                  <StudioIcon name="up" size={15} />
                </button>
                <button
                  className="studio-icon-button"
                  type="button"
                  title="Descer faixa de notas"
                  aria-label="Descer faixa de notas"
                  onClick={() =>
                    setPitchCenter(
                      clamp(
                        pitchWindowCenter(range) - 3,
                        MIDI_MIN + (pitchZoom - 1) / 2,
                        MIDI_MAX - (pitchZoom - 1) / 2,
                      ),
                    )
                  }
                >
                  <StudioIcon name="down" size={15} />
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="studio-plot">
          <canvas
            ref={canvasRef}
            className="studio-plot__canvas studio-plot__canvas--editor"
            role="group"
            tabIndex={0}
            aria-label="Notas da referência. Use as setas para selecionar uma nota."
            onPointerDown={beginSelection}
            onPointerMove={(event) => {
              if (selectionDrag.current?.pointerId === event.pointerId) {
                moveSelection(event)
                return
              }
              const point = plotPoint(event)
              if (!playing)
                setHoverTime(
                  point.x >= gutter && point.y >= layout.top ? xToTime(point.x, layout) : null,
                )
            }}
            onPointerUp={finishSelection}
            onPointerCancel={finishSelection}
            onLostPointerCapture={finishSelection}
            onPointerLeave={() => setHoverTime(null)}
            onClick={(event) => {
              if (skipClick.current) {
                skipClick.current = false
                return
              }
              const point = plotPoint(event)
              if (point.x < gutter) return
              const note = showReference ? hitEditorNote(shapes, point.x, point.y) : null
              if (note) {
                if (event.shiftKey) {
                  setNoteRange({
                    anchorId: noteRange?.anchorId ?? selectedId ?? note.id,
                    focusId: note.id,
                  })
                } else {
                  setNoteRange(null)
                }
                clearOccurrenceSelection()
                editor.onSelect(note.id)
              } else {
                setNoteRange(null)
                clearOccurrenceSelection()
                seekFromEditor(xToTime(point.x, layout))
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setNoteRange(null)
                clearOccurrenceSelection()
                editor.onSelect(null)
              } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft')
                selectAdjacentNote(event.key === 'ArrowRight' ? 1 : -1, event.shiftKey)
              else return
              event.preventDefault()
            }}
          />
          {excerptStart !== null && excerptEnd !== null && excerptEnd > excerptStart && (
            <span
              className="studio-excerpt"
              aria-hidden="true"
              style={{
                left: timeToX(excerptStart, layout),
                width: timeToX(excerptEnd, layout) - timeToX(excerptStart, layout),
              }}
            />
          )}
          <div
            className="studio-ruler-target"
            style={{ left: gutter, height: layout.top }}
            role="slider"
            tabIndex={0}
            aria-label="Régua de reprodução"
            aria-valuemin={0}
            aria-valuemax={duration}
            aria-valuenow={displayedPosition}
            aria-valuetext={formatStudioTime(displayedPosition, true)}
            onPointerEnter={() => setHoverTime(null)}
            onPointerDown={pressRuler}
            onPointerMove={moveRuler}
            onPointerUp={(event) => finishRuler(event)}
            onPointerCancel={(event) => finishRuler(event, true)}
            onLostPointerCapture={(event) => finishRuler(event, true)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && rulerDrag.current) {
                event.preventDefault()
                const pointerId = rulerDrag.current.pointerId
                rulerDrag.current = null
                session.finishScrub(true)
                if (event.currentTarget.hasPointerCapture(pointerId))
                  event.currentTarget.releasePointerCapture(pointerId)
                return
              }
              const next = timeFromKey(event, position, duration, event.shiftKey ? 5 : 1)
              if (next === null) return
              event.preventDefault()
              seekFromEditor(clamp(next, 0, duration))
            }}
          />
          {displayedPosition >= start && displayedPosition <= end && (
            <span className="studio-playhead" style={{ left: x }} aria-hidden="true" />
          )}
          {inspected !== null && (
            <span
              className="studio-inspect-line"
              style={{ left: timeToX(inspected, layout) }}
              aria-hidden="true"
            />
          )}
        </div>

        <div className="studio-overview">
          <div className="studio-overview__label">
            <StudioIcon name="timeline" />
            <span>Visão geral</span>
          </div>
          <div className="studio-overview__lane">
            <div
              className="studio-overview__navigation"
              role="slider"
              tabIndex={0}
              aria-label="Trecho visível da música"
              aria-valuemin={0}
              aria-valuemax={Math.max(0, duration - span)}
              aria-valuenow={start}
              aria-valuetext={`${formatStudioTime(start)} a ${formatStudioTime(end)}`}
              onPointerDown={(event) => {
                if (span >= duration || event.button !== 0) return
                const time = overviewTime(event)
                overviewDrag.current = overviewGrabOffset(time, start, span)
                event.currentTarget.setPointerCapture(event.pointerId)
                event.currentTarget.focus()
                pan(time - overviewDrag.current)
              }}
              onPointerMove={(event) => {
                if (overviewDrag.current !== null) pan(overviewTime(event) - overviewDrag.current)
              }}
              onLostPointerCapture={() => {
                overviewDrag.current = null
              }}
              onKeyDown={(event) => {
                const next = timeFromKey(event, start, Math.max(0, duration - span), span / 4)
                if (next === null) return
                event.preventDefault()
                pan(next)
              }}
            >
              <canvas ref={overviewRef} aria-hidden="true" />
              <span
                className="studio-overview__window"
                style={{
                  left: `${(100 * start) / duration}%`,
                  width: `${(100 * span) / duration}%`,
                }}
                aria-hidden="true"
              />
              <span
                className="studio-overview__cursor"
                style={{ left: `${(100 * displayedPosition) / duration}%` }}
                aria-hidden="true"
              />
            </div>
            <div className="studio-overview__times">
              <span>00:00</span>
              <span>{formatStudioTime(duration)}</span>
            </div>
          </div>
        </div>

        <div className="studio-roll-footer">
          <span className="studio-roll-footer__range">
            <strong>
              {formatStudioTime(start)} – {formatStudioTime(end)}
            </strong>
            <span aria-hidden="true">·</span>
            {midiToNoteLabel(minMidi)} – {midiToNoteLabel(maxMidi)}
          </span>
          <button
            type="button"
            className="studio-action studio-action--minimal"
            aria-pressed={follow}
            onClick={restartFollowing}
          >
            <StudioIcon name="follow" size={16} /> Seguir cursor
          </button>
        </div>
      </div>
      <div className="studio-inspector-column">
        {editor.inspector(guideReading, readTime, inspected !== null)}
        <PracticePanel
          config={practiceConfig}
          duration={duration}
          active={session.practice}
          playing={playing}
          hasTake={showTake}
          feedback={practiceEvaluation}
          referenceAvailable={guideNotes.length > 0}
          practiceRanges={session.practiceRanges}
          equivalentAttemptCount={equivalentAttemptCount}
          occurrences={occurrences}
          activeOccurrenceId={activeOccurrenceId}
          onConfig={changePracticeConfig}
          onStart={startPractice}
          onEnd={endPractice}
          onNavigateOccurrence={navigateOccurrence}
          onPracticeOccurrence={practiceOccurrence}
          onSelectExecution={selectExecution}
          onShowEvolution={toggleEvolution}
          evolutionOpen={evolutionShown}
        />
        {evolutionShown && practice?.evolution && (
          <PracticeEvolutionPanel
            evolution={practice.evolution}
            loading={practice.evolutionLoading}
            error={practice.evolutionError}
            onClose={() => {
              setEvolutionOpen(false)
              practice.onCloseEvolution()
            }}
          />
        )}
        <ExecutionReview
          analysis={executionAnalysis}
          evaluation={musicalEvaluation}
          selectedNoteId={editor.selectedId}
          selection={selectionWindow}
          referenceAvailable={guideSamples.length > 0}
          hasTake={showTake}
          onClear={() => {
            clearOccurrenceSelection()
            setSelection(null)
          }}
          onSelectExecution={selectExecution}
          onSelectNote={(id) => {
            setNoteRange(null)
            clearOccurrenceSelection()
            editor.onSelect(id)
          }}
        />
        {comparison.length > 0 && onEndComparison && (
          <TakeComparison
            entries={comparisonEntries}
            region={comparisonWindow}
            onClose={onEndComparison}
          />
        )}
        {aside}
      </div>
    </div>
  )
}
