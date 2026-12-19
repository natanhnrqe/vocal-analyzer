import type { openLiveCapture } from '../../audio/live/capture.ts'
import type { LiveEvent } from '../../audio/live/protocol.ts'
import { errorMessage } from '../../utils/errors.ts'
import { clamp } from '../library/pianoRollModel.ts'
import { samePracticeRegion, type PracticeRegion } from './practiceModel.ts'
import {
  alignCapturePasses,
  heardContextTime,
  playbackDuration,
  songPosition,
  type CaptureAlignment,
  type PlaybackExcerpt,
  type PlaybackInterval,
} from './sessionTiming.ts'
import { createSongTake } from './songTake.ts'

type PlaybackPhase = 'ready' | 'loading' | 'playing' | 'paused' | 'ended'
type MicrophonePhase = 'off' | 'opening' | 'ready' | 'muted' | 'failed'

interface SessionState {
  duration: number
  position: number
  previewPosition: number | null
  excerpt: PlaybackExcerpt | null
  phase: PlaybackPhase
  microphone: MicrophonePhase
  playbackError: string
  microphoneError: string
  volume: number
  latencyMs: number
  takeVersion: number
  draining: boolean
  /** Execução encerrada e preservada em memória para revisão. */
  reviewing: boolean
  /** Identifica a execução atual; muda ao descartar ou iniciar outra. */
  takeId: number
  /** A reprodução atual foi iniciada como prática de um trecho. */
  practice: boolean
  /** Trechos praticados na execução atual, sem repetições equivalentes. */
  practiceRanges: PracticeRegion[]
}

interface Run extends PlaybackInterval {
  source: AudioBufferSourceNode
  excerpt: PlaybackExcerpt | null
  heardAt: number
  endAt: number
  unexpectedEnd: boolean
  drainUntil: number | null
  alignment: CaptureAlignment | null
  recordingPass: number | null
}

interface SessionOptions {
  audioUrl: string
  trackDuration: number
  initialPosition: number
  openCapture: typeof openLiveCapture
  createContext?: () => AudioContext
  fetchAudio?: (url: string, signal: AbortSignal) => Promise<ArrayBuffer>
  now?: () => number
}

const START_LEAD_SECONDS = 0.045
const END_TOLERANCE_SECONDS = 0.035
const CAPTURE_TAIL_MS = 180
const ANALYSIS_TAIL_MS = 80

async function fetchAudio(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error('Não foi possível carregar o áudio da referência.')
  return response.arrayBuffer()
}

function createContext() {
  if (typeof AudioContext === 'undefined') throw new Error('Este navegador não oferece Web Audio.')
  return new AudioContext({ latencyHint: 'interactive' })
}

export function createSongSession(options: SessionOptions) {
  const now = options.now ?? (() => performance.now())
  const take = createSongTake()
  const listeners = new Set<() => void>()
  let state: SessionState = {
    duration: options.trackDuration,
    position: options.initialPosition,
    previewPosition: null,
    excerpt: null,
    phase: 'ready',
    microphone: 'off',
    playbackError: '',
    microphoneError: '',
    volume: 0.8,
    latencyMs: 0,
    takeVersion: 0,
    draining: false,
    reviewing: false,
    takeId: 0,
    practice: false,
    practiceRanges: [],
  }

  let context: AudioContext | null = null
  let removeContextListener: (() => void) | null = null
  let gain: GainNode | null = null
  let decoded: AudioBuffer | null = null
  let pending: { controller: AbortController; requested: PlaybackExcerpt | null } | null = null
  let run: Run | null = null
  let capture: ReturnType<typeof openLiveCapture> | null = null
  let captureId = 0
  let inputLatency: number | null = null
  let scrub: { resume: boolean; phase: PlaybackPhase } | null = null
  let lastPositionUpdate = -Infinity
  let lastTakeUpdate = -Infinity

  function publish(changes: Partial<SessionState>) {
    if (
      (Object.keys(changes) as (keyof SessionState)[]).every((key) => changes[key] === state[key])
    )
      return
    state = { ...state, ...changes }
    for (const listener of listeners) listener()
  }

  function clearPractice() {
    return { practice: false as const, practiceRanges: [] as PracticeRegion[] }
  }

  function rangeAfterPractice(ranges: readonly PracticeRegion[], excerpt: PlaybackExcerpt) {
    const range = { startSeconds: excerpt.start, endSeconds: excerpt.end }
    return ranges.some((item) => samePracticeRegion(item, range)) ? [...ranges] : [...ranges, range]
  }

  function heardAt(current: Run, time: number) {
    current.heardAt = Math.max(current.heardAt, heardContextTime(context!, time))
    return current.heardAt
  }

  function currentPosition() {
    if (!run || !context || run.drainUntil !== null) return state.position
    return songPosition(Math.min(heardAt(run, now()), run.endAt), run, run.excerpt)
  }

  function disconnectMicrophone() {
    const previous = capture
    captureId++
    capture = null
    inputLatency = null
    if (run) run.alignment = null
    previous?.stop()
    take.breakPass()
  }

  function stopPlayback() {
    const previous = run
    run = null
    if (previous) {
      previous.source.onended = null
      previous.source.stop()
      previous.source.disconnect()
    }
    const loading = pending
    pending = null
    loading?.controller.abort()
    capture?.setPaused(true)
    take.breakPass()
  }

  function pause() {
    const position = currentPosition()
    stopPlayback()
    scrub = null
    publish({
      position,
      phase: 'paused',
      previewPosition: null,
      draining: false,
      takeVersion: take.version(),
    })
  }

  function interrupt(message: string) {
    pause()
    disconnectMicrophone()
    publish({
      playbackError: message,
      microphone: 'off',
    })
  }

  function handleHidden() {
    if (pending || run || capture || scrub) {
      interrupt('A sessão foi pausada ao sair da aba. Retome a reprodução quando voltar.')
    }
  }

  function releaseContext() {
    const previous = context
    context = null
    removeContextListener?.()
    removeContextListener = null
    gain?.disconnect()
    gain = null
    decoded = null
    if (previous && previous.state !== 'closed') void previous.close().catch(() => {})
  }

  function audioContext() {
    if (context?.state === 'closed') releaseContext()
    if (context) return context
    const audio = (options.createContext ?? createContext)()
    const output = audio.createGain()
    output.gain.value = state.volume
    output.connect(audio.destination)
    function stateChanged() {
      if (context !== audio || audio.state === 'running') return
      if (run || capture || scrub || pending) {
        interrupt(
          capture
            ? 'O áudio foi interrompido. Retome a reprodução e reative o microfone para cantar junto.'
            : 'O áudio foi interrompido. Pressione reproduzir para continuar.',
        )
      }
    }
    audio.addEventListener('statechange', stateChanged)
    removeContextListener = () => audio.removeEventListener('statechange', stateChanged)
    context = audio
    gain = output
    return audio
  }

  function armCapture(current: Run) {
    if (
      !context ||
      inputLatency === null ||
      state.microphone !== 'ready' ||
      current.drainUntil !== null
    )
      return

    const armedAt = context.currentTime
    const outputDelay = Math.max(0, armedAt - heardContextTime(context, now()))
    current.alignment = {
      armedAt,
      delaySeconds: outputDelay + inputLatency + state.latencyMs / 1000,
    }
    current.recordingPass = null
    capture?.setPaused(false)
  }

  function startRun(
    audio: AudioContext,
    buffer: AudioBuffer,
    offset: number,
    excerpt: PlaybackExcerpt | null,
    practiceMode = false,
  ) {
    const duration = playbackDuration(buffer.duration, options.trackDuration)
    const source = audio.createBufferSource()
    const startsAt = audio.currentTime + START_LEAD_SECONDS
    const endAt = excerpt?.repeat
      ? Infinity
      : startsAt + Math.max(0, Math.min(excerpt?.end ?? duration, buffer.duration) - offset)
    const next: Run = {
      source,
      startsAt,
      offset,
      duration,
      excerpt,
      endAt,
      heardAt: 0,
      unexpectedEnd: false,
      drainUntil: null,
      alignment: null,
      recordingPass: null,
    }
    source.buffer = buffer
    source.connect(gain!)
    if (excerpt?.repeat) {
      source.loop = true
      source.loopStart = excerpt.start
      source.loopEnd = excerpt.end
    }
    source.onended = () => {
      if (run !== next || audio.currentTime + END_TOLERANCE_SECONDS >= next.endAt) return
      next.endAt = Math.max(next.startsAt, audio.currentTime)
      next.unexpectedEnd = true
      if (next.alignment) next.alignment.endedAt = next.endAt
    }
    try {
      source.start(
        startsAt,
        Math.min(offset, buffer.duration),
        excerpt && !excerpt.repeat ? excerpt.end - offset : undefined,
      )
    } catch (failure) {
      source.onended = null
      source.disconnect()
      throw failure
    }
    run = next
    lastPositionUpdate = lastTakeUpdate = -Infinity
    armCapture(next)
    const practicing = practiceMode && excerpt !== null
    // Cantar fora do trecho durante a captura mistura material novo à execução,
    // então a associação deixa de valer em vez de rotular o take inteiro.
    const practiceRanges = practicing
      ? rangeAfterPractice(state.practiceRanges, excerpt)
      : practiceMode || capture === null
        ? state.practiceRanges
        : []
    publish({
      duration,
      position: offset,
      excerpt,
      phase: 'playing',
      draining: false,
      practice: practicing,
      practiceRanges,
    })
  }

  function finishRun(current: Run) {
    const closeMicrophone = !current.excerpt || current.unexpectedEnd
    stopPlayback()
    if (closeMicrophone) disconnectMicrophone()
    publish({
      draining: false,
      microphone: closeMicrophone ? 'off' : state.microphone,
      takeVersion: take.version(),
      reviewing: closeMicrophone && !take.isEmpty() ? true : state.reviewing,
    })
  }

  function advance(time = now()) {
    const current = run
    if (!current || !context) return
    if (current.drainUntil !== null) {
      if (time >= current.drainUntil) finishRun(current)
      return
    }

    const audible = heardAt(current, time)
    if (audible >= current.endAt) {
      const position = current.unexpectedEnd
        ? songPosition(current.endAt, current, current.excerpt)
        : (current.excerpt?.end ?? current.duration)
      const needsDrain = current.alignment !== null
      // The device can deliver the final samples after playback has become silent.
      const deviceDelay = (inputLatency ?? 0) * 1000 + Math.max(0, state.latencyMs)
      current.drainUntil = time + Math.max(CAPTURE_TAIL_MS, deviceDelay + ANALYSIS_TAIL_MS)
      publish({
        position,
        phase: current.excerpt && !current.unexpectedEnd ? 'paused' : 'ended',
        draining: needsDrain,
        takeVersion: take.version(),
        playbackError: current.unexpectedEnd
          ? 'A reprodução terminou antes do trecho previsto.'
          : '',
      })
      if (!needsDrain) finishRun(current)
      return
    }

    const changes: Partial<SessionState> = {}
    if (time - lastPositionUpdate >= 32) {
      changes.position = songPosition(audible, current, current.excerpt)
      lastPositionUpdate = time
    }
    if (time - lastTakeUpdate >= 72) {
      changes.takeVersion = take.version()
      lastTakeUpdate = time
    }
    publish(changes)
  }

  async function requestPlayback(
    requestedExcerpt: PlaybackExcerpt | undefined,
    practiceMode: boolean,
  ) {
    if (scrub || (!requestedExcerpt && state.phase === 'playing')) return
    stopPlayback()
    const command = { controller: new AbortController(), requested: requestedExcerpt ?? null }
    pending = command
    publish({ phase: 'loading', draining: false, playbackError: '' })
    try {
      const audio = audioContext()
      if (audio.state !== 'running') await audio.resume()
      if (pending !== command) return
      if (!decoded) {
        const bytes = await (options.fetchAudio ?? fetchAudio)(
          options.audioUrl,
          command.controller.signal,
        )
        if (pending !== command) return
        try {
          const buffer = await audio.decodeAudioData(bytes)
          if (pending !== command) return
          decoded = buffer
        } catch {
          throw new Error('O navegador não conseguiu decodificar a faixa de áudio.')
        }
      }
      if (audio.state !== 'running')
        throw new Error('A reprodução foi interrompida. Tente novamente.')
      const duration = playbackDuration(decoded.duration, options.trackDuration)
      const resume =
        state.excerpt && state.position >= state.excerpt.start && state.position < state.excerpt.end
          ? state.excerpt
          : null
      const desired = command.requested ?? resume
      const excerpt = desired
        ? {
            start: clamp(desired.start, 0, decoded.duration),
            end: clamp(desired.end, 0, decoded.duration),
            repeat: desired.repeat,
          }
        : null
      if (excerpt && !(excerpt.end > excerpt.start))
        throw new Error('Selecione um trecho dentro da música.')
      const offset =
        command.requested && excerpt
          ? excerpt.start
          : state.position < duration
            ? state.position
            : 0
      pending = null
      try {
        startRun(audio, decoded, offset, excerpt, practiceMode)
      } catch (failure) {
        publish({ playbackError: errorMessage(failure), phase: 'paused' })
      }
    } catch (failure) {
      if (pending === command) publish({ playbackError: errorMessage(failure), phase: 'paused' })
    } finally {
      if (pending === command) pending = null
    }
  }

  function play(requestedExcerpt?: PlaybackExcerpt) {
    return requestPlayback(requestedExcerpt, !requestedExcerpt && state.practice)
  }

  /** Inicia ou reinicia a reprodução limitada ao trecho, em modo de prática. */
  function startPractice(excerpt: PlaybackExcerpt) {
    return requestPlayback(excerpt, true)
  }

  function seek(seconds: number) {
    const position = clamp(seconds, 0, state.duration)
    if (pending) {
      pending.requested = null
      publish({ position, excerpt: null, practice: false })
      return
    }
    const resume = state.phase === 'playing'
    stopPlayback()
    scrub = null
    publish({
      position,
      excerpt: null,
      previewPosition: null,
      draining: false,
      takeVersion: take.version(),
      practice: false,
      phase: resume || state.phase === 'ended' ? 'paused' : state.phase,
    })
    if (resume && position < state.duration) void play()
  }

  function beginScrub(seconds: number) {
    if (scrub) return
    const phase = state.phase
    const position = currentPosition()
    scrub = { phase, resume: phase === 'playing' || phase === 'loading' }
    stopPlayback()
    publish({
      position,
      phase: 'paused',
      draining: false,
      takeVersion: take.version(),
      previewPosition: clamp(seconds, 0, state.duration),
    })
  }

  function previewScrub(seconds: number) {
    if (scrub) publish({ previewPosition: clamp(seconds, 0, state.duration) })
  }

  function finishScrub(cancel = false) {
    if (!scrub) return
    const saved = scrub
    const position = cancel ? state.position : (state.previewPosition ?? state.position)
    scrub = null
    publish({
      previewPosition: null,
      position,
      excerpt: cancel ? state.excerpt : null,
      practice: cancel ? state.practice : false,
      phase: saved.resume || saved.phase === 'ended' ? 'paused' : saved.phase,
    })
    if (saved.resume && position < state.duration) void play()
  }

  function stop() {
    stopPlayback()
    disconnectMicrophone()
    scrub = null
    publish({
      position: 0,
      excerpt: null,
      previewPosition: null,
      phase: 'ready',
      draining: false,
      microphone: 'off',
      microphoneError: '',
      playbackError: '',
      takeVersion: take.version(),
      reviewing: !take.isEmpty(),
      practice: false,
    })
  }

  function finishCapture() {
    const position = currentPosition()
    stopPlayback()
    disconnectMicrophone()
    scrub = null
    publish({
      position,
      previewPosition: null,
      phase: 'paused',
      microphone: 'off',
      microphoneError: '',
      draining: false,
      takeVersion: take.version(),
      reviewing: !take.isEmpty(),
      practice: false,
    })
  }

  /** Encerra a prática do trecho, mantendo a execução para revisão e salvamento. */
  function endPractice() {
    const position = currentPosition()
    stopPlayback()
    disconnectMicrophone()
    scrub = null
    publish({
      position,
      previewPosition: null,
      excerpt: null,
      phase: 'paused',
      microphone: 'off',
      microphoneError: '',
      draining: false,
      takeVersion: take.version(),
      reviewing: !take.isEmpty(),
      practice: false,
    })
  }

  function discardTake() {
    take.clear()
    publish({
      reviewing: false,
      takeVersion: take.version(),
      takeId: state.takeId + 1,
      ...clearPractice(),
    })
  }

  function openMicrophone() {
    const id = ++captureId
    publish({ microphone: 'opening', microphoneError: '' })
    function fail(failure: unknown) {
      if (id !== captureId) return
      if (inputLatency !== null && (run || pending || scrub)) pause()
      disconnectMicrophone()
      publish({
        microphone: 'failed',
        microphoneError: errorMessage(failure),
        takeVersion: take.version(),
      })
    }
    try {
      capture = options.openCapture(
        1200,
        {
          onReady(latency) {
            if (id !== captureId) return
            inputLatency = latency
            publish({ microphone: 'ready' })
            if (run) armCapture(run)
          },
          onMute(muted) {
            if (id !== captureId) return
            publish({ microphone: muted ? 'muted' : 'ready' })
            if (!run) return
            if (muted) {
              run.alignment = null
              capture?.setPaused(true)
              take.breakPass()
              publish({ takeVersion: take.version() })
            } else armCapture(run)
          },
          onEvents(events, origin) {
            if (id !== captureId || !run?.alignment) return
            try {
              for (const aligned of alignCapturePasses(
                events,
                origin,
                run,
                run.alignment,
                run.excerpt,
              )) {
                if (run.recordingPass !== aligned.pass) {
                  take.breakPass()
                  run.recordingPass = aligned.pass
                }
                take.append(aligned.events)
              }
            } catch (failure) {
              fail(failure)
            }
          },
          onFailure: fail,
        },
        audioContext(),
      )
      capture.setPaused(!run?.alignment)
    } catch (failure) {
      fail(failure)
    }
  }

  function toggleMicrophone() {
    if (capture) {
      disconnectMicrophone()
      publish({ microphone: 'off', microphoneError: '', takeVersion: take.version() })
      return
    }
    if (state.reviewing) {
      take.clear()
      publish({
        reviewing: false,
        takeVersion: take.version(),
        takeId: state.takeId + 1,
        ...clearPractice(),
      })
    }
    openMicrophone()
  }

  function startNewTake() {
    take.clear()
    publish({
      reviewing: false,
      microphoneError: '',
      takeVersion: take.version(),
      takeId: state.takeId + 1,
      ...clearPractice(),
    })
    if (!capture) openMicrophone()
  }

  /** Abre uma execução salva em modo de revisão, sem ativar o microfone. */
  function loadTake(
    passes: readonly (readonly LiveEvent[])[],
    practiceRange: PracticeRegion | null = null,
  ) {
    // Valida antes de interromper a reprodução: dado inválido não descarta o take atual.
    take.load(passes)
    stopPlayback()
    disconnectMicrophone()
    scrub = null
    // Preserva a janela de seleção e a navegação; a identidade da captura só
    // muda ao descartar ou iniciar uma nova execução.
    publish({
      previewPosition: null,
      phase: 'paused',
      microphone: 'off',
      microphoneError: '',
      playbackError: '',
      draining: false,
      takeVersion: take.version(),
      reviewing: !take.isEmpty(),
      practice: false,
      practiceRanges: practiceRange ? [practiceRange] : [],
    })
  }

  return {
    take,
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    advance,
    handleHidden,
    play,
    startPractice,
    pause,
    seek,
    beginScrub,
    previewScrub,
    finishScrub,
    stop,
    toggleMicrophone,
    finishCapture,
    endPractice,
    discardTake,
    startNewTake,
    loadTake,
    setLatencyMs: (latencyMs: number) => publish({ latencyMs }),
    changeVolume(volume: number) {
      publish({ volume })
      if (gain && context) gain.gain.setTargetAtTime(volume, context.currentTime, 0.015)
    },
    clearTake() {
      take.clear()
      publish({
        reviewing: false,
        takeVersion: take.version(),
        takeId: state.takeId + 1,
        ...clearPractice(),
      })
    },
    dispose() {
      stopPlayback()
      disconnectMicrophone()
      scrub = null
      releaseContext()
    },
  }
}
