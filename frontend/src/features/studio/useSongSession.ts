import { useCallback, useEffect, useRef, useState } from 'react'
import { openLiveCapture } from '../../audio/live/capture'
import { errorMessage } from '../../utils/errors'
import { clamp } from '../library/pianoRollModel'
import {
  alignCapturePass,
  excerptPosition,
  heardContextTime,
  playbackDuration,
  songPosition,
  type CaptureAlignment,
  type PlaybackExcerpt,
  type PlaybackInterval,
} from './sessionTiming'
import { createSongTake } from './songTake'

type PlaybackPhase = 'ready' | 'loading' | 'playing' | 'paused' | 'ended'
type MicrophonePhase = 'off' | 'opening' | 'ready' | 'muted' | 'failed'

interface Run extends PlaybackInterval {
  source: AudioBufferSourceNode
  alignment: CaptureAlignment | null
  manualDelaySeconds: number
  recordingPass: number | null
  excerpt: PlaybackExcerpt | null
}

const DEFAULT_VOLUME = 0.8
const START_LEAD_SECONDS = 0.045
const CAPTURE_TAIL_MS = 180

export function useSongSession(audioUrl: string, trackDuration: number, initialPosition = 0) {
  const [take] = useState(createSongTake)
  const [takeVersion, setTakeVersion] = useState(0)
  const [duration, setDuration] = useState(trackDuration)
  const [position, setPosition] = useState(initialPosition)
  const [excerpt, setExcerpt] = useState<PlaybackExcerpt | null>(null)
  const [phase, setPhase] = useState<PlaybackPhase>('ready')
  const [microphone, setMicrophone] = useState<MicrophonePhase>('off')
  const [playbackError, setPlaybackError] = useState('')
  const [microphoneError, setMicrophoneError] = useState('')
  const [volume, setVolume] = useState(DEFAULT_VOLUME)
  const [latencyMs, setLatencyMs] = useState(0)

  const context = useRef<AudioContext | null>(null)
  const gain = useRef<GainNode | null>(null)
  const decoded = useRef<AudioBuffer | null>(null)
  const pending = useRef<AbortController | null>(null)
  const run = useRef<Run | null>(null)
  const cursor = useRef(initialPosition)
  const capture = useRef<ReturnType<typeof openLiveCapture> | null>(null)
  const inputLatency = useRef<number | null>(null)
  const drain = useRef<ReturnType<typeof setTimeout> | null>(null)

  const moveTo = useCallback((seconds: number) => {
    cursor.current = seconds
    setPosition(seconds)
  }, [])

  const disconnectMicrophone = useCallback(() => {
    capture.current?.stop()
    capture.current = null
    inputLatency.current = null
    if (run.current) run.current.alignment = null
  }, [])

  const stopRun = useCallback(() => {
    if (drain.current !== null) clearTimeout(drain.current)
    drain.current = null
    pending.current?.abort()
    pending.current = null
    const current = run.current
    if (!current) return
    run.current = null
    current.source.stop()
    current.source.disconnect()
  }, [])

  const readCursor = useCallback(() => {
    const current = run.current
    if (!current || !context.current) return cursor.current
    const heardAt = heardContextTime(context.current, performance.now())
    if (current.excerpt) return excerptPosition(heardAt - current.startsAt, current.excerpt)
    return Math.max(cursor.current, songPosition(heardAt, current))
  }, [])

  const pause = useCallback(() => {
    const seconds = readCursor()
    stopRun()
    moveTo(seconds)
    setTakeVersion(take.version())
    setPhase('paused')
  }, [moveTo, readCursor, stopRun, take])

  const interrupt = useCallback(
    (message: string) => {
      pause()
      disconnectMicrophone()
      setMicrophone(message ? 'failed' : 'off')
      setMicrophoneError(message)
    },
    [disconnectMicrophone, pause],
  )

  // Transport and capture resources belong to the mounted track, including pending loads.
  useEffect(() => {
    function handleVisibility() {
      if (document.hidden && (capture.current || run.current || pending.current)) {
        interrupt(capture.current ? 'Sessão pausada. Ative o microfone para continuar.' : '')
      }
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility)
      stopRun()
      disconnectMicrophone()
      const audioContext = context.current
      context.current = null
      decoded.current = null
      gain.current = null
      if (audioContext && audioContext.state !== 'closed') void audioContext.close().catch(() => {})
    }
  }, [disconnectMicrophone, interrupt, stopRun])

  useEffect(() => {
    if (phase !== 'playing') return
    let frame = 0
    let lastUpdate = -Infinity
    let lastTakeUpdate = -Infinity

    function update(now: number) {
      const current = run.current
      if (!current) return
      const seconds = readCursor()
      if (current.excerpt && !current.excerpt.repeat && seconds >= current.excerpt.end) {
        moveTo(current.excerpt.end)
        setPhase('paused')
        setTakeVersion(take.version())
        if (current.alignment) {
          drain.current = setTimeout(() => {
            stopRun()
            setTakeVersion(take.version())
          }, CAPTURE_TAIL_MS)
        } else {
          stopRun()
        }
        return
      }
      if (!current.excerpt && seconds >= current.duration) {
        moveTo(current.duration)
        setPhase('ended')
        drain.current = setTimeout(() => {
          stopRun()
          disconnectMicrophone()
          setMicrophone('off')
          setTakeVersion(take.version())
        }, CAPTURE_TAIL_MS)
        return
      }
      if (now - lastUpdate >= 32) {
        moveTo(seconds)
        lastUpdate = now
      }
      if (now - lastTakeUpdate >= 72) {
        setTakeVersion(take.version())
        lastTakeUpdate = now
      }
      frame = requestAnimationFrame(update)
    }

    frame = requestAnimationFrame(update)
    return () => cancelAnimationFrame(frame)
  }, [disconnectMicrophone, moveTo, phase, readCursor, stopRun, take])

  function audioContext() {
    if (context.current?.state === 'closed') context.current = null
    if (context.current) return context.current
    if (typeof AudioContext === 'undefined')
      throw new Error('Este navegador não oferece Web Audio.')
    const audio = new AudioContext({ latencyHint: 'interactive' })
    const output = audio.createGain()
    output.gain.value = volume
    output.connect(audio.destination)
    audio.addEventListener('statechange', () => {
      if (context.current !== audio || audio.state === 'running' || !run.current) return
      interrupt(capture.current ? 'Áudio interrompido. Ative o microfone para continuar.' : '')
      setPlaybackError('A reprodução foi interrompida. Pressione reproduzir para continuar.')
    })
    context.current = audio
    gain.current = output
    return audio
  }

  function armCapture(current: Run) {
    const audio = context.current
    if (!audio || inputLatency.current === null) return
    const outputDelay = Math.max(0, audio.currentTime - heardContextTime(audio, performance.now()))
    current.alignment = {
      armedAt: audio.currentTime,
      delaySeconds: outputDelay + inputLatency.current + current.manualDelaySeconds,
    }
    current.recordingPass = null
  }

  function startRun(
    audio: AudioContext,
    buffer: AudioBuffer,
    offset: number,
    excerpt: PlaybackExcerpt | null = null,
  ) {
    const source = audio.createBufferSource()
    source.buffer = buffer
    source.connect(gain.current!)
    const next: Run = {
      source,
      startsAt: audio.currentTime + START_LEAD_SECONDS,
      offset,
      duration: playbackDuration(buffer.duration, trackDuration),
      alignment: null,
      manualDelaySeconds: latencyMs / 1000,
      recordingPass: null,
      excerpt,
    }
    if (excerpt?.repeat) {
      source.loop = true
      source.loopStart = excerpt.start
      source.loopEnd = excerpt.end
    }
    source.start(
      next.startsAt,
      Math.min(offset, buffer.duration),
      excerpt && !excerpt.repeat ? excerpt.end - excerpt.start : undefined,
    )
    run.current = next
    armCapture(next)
    setExcerpt(excerpt)
    moveTo(offset)
    setPhase('playing')
  }

  async function play(requestedExcerpt?: PlaybackExcerpt) {
    if (!requestedExcerpt && run.current && drain.current === null) return
    stopRun()
    const command = new AbortController()
    pending.current = command
    setPhase('loading')
    setPlaybackError('')

    try {
      const audio = audioContext()
      await audio.resume()
      if (pending.current !== command) return
      let buffer = decoded.current
      if (!buffer) {
        const response = await fetch(audioUrl, { signal: command.signal })
        if (!response.ok) throw new Error('Não foi possível carregar o áudio da referência.')
        try {
          buffer = await audio.decodeAudioData(await response.arrayBuffer())
        } catch {
          throw new Error('O navegador não conseguiu decodificar a faixa de áudio.')
        }
        if (pending.current !== command) return
        decoded.current = buffer
        setDuration(playbackDuration(buffer.duration, trackDuration))
      }
      if (audio.state !== 'running')
        throw new Error('A reprodução foi interrompida. Tente novamente.')
      const end = playbackDuration(buffer.duration, trackDuration)
      if (requestedExcerpt) {
        const bounded = {
          start: clamp(requestedExcerpt.start, 0, buffer.duration),
          end: clamp(requestedExcerpt.end, 0, buffer.duration),
          repeat: requestedExcerpt.repeat,
        }
        if (!(bounded.end > bounded.start)) throw new Error('Selecione um trecho dentro da música.')
        startRun(audio, buffer, bounded.start, bounded)
        return
      }
      startRun(audio, buffer, cursor.current >= end ? 0 : cursor.current)
    } catch (failure) {
      if (pending.current === command) {
        setPlaybackError(errorMessage(failure))
        setPhase('paused')
      }
    } finally {
      if (pending.current === command) pending.current = null
    }
  }

  function seek(seconds: number) {
    const next = clamp(seconds, 0, duration)
    setExcerpt(null)
    const current = run.current
    const audio = context.current
    const buffer = decoded.current
    if (current && drain.current === null && audio && buffer) {
      stopRun()
      if (next < duration) {
        startRun(audio, buffer, next)
        return
      }
      setPhase('paused')
    }
    moveTo(next)
  }

  function stop() {
    stopRun()
    disconnectMicrophone()
    setMicrophone('off')
    setMicrophoneError('')
    setPlaybackError('')
    setExcerpt(null)
    setTakeVersion(take.version())
    moveTo(0)
    setPhase('ready')
  }

  function toggleMicrophone() {
    if (capture.current) {
      disconnectMicrophone()
      setMicrophone('off')
      setTakeVersion(take.version())
      return
    }
    setMicrophoneError('')
    setMicrophone('opening')
    let opened = false

    function fail(failure: unknown) {
      if (opened && (run.current || pending.current)) pause()
      disconnectMicrophone()
      setMicrophone('failed')
      setMicrophoneError(errorMessage(failure))
    }

    try {
      capture.current = openLiveCapture(
        1200,
        {
          onReady(latency) {
            opened = true
            inputLatency.current = latency
            setMicrophone('ready')
            if (run.current) armCapture(run.current)
          },
          onMute(muted) {
            setMicrophone(muted ? 'muted' : 'ready')
            if (!run.current) return
            if (muted) run.current.alignment = null
            else armCapture(run.current)
          },
          onEvents(events, origin) {
            const current = run.current
            if (!current?.alignment) return
            const aligned = alignCapturePass(
              events,
              origin,
              current,
              current.alignment,
              current.excerpt,
            )
            if (!aligned) return
            if (current.recordingPass !== aligned.pass) {
              // A new pass replaces the take from its entry point, leaving earlier sections intact.
              take.breakAt(aligned.start)
              current.recordingPass = aligned.pass
            }
            take.append(aligned.events)
          },
          onFailure: fail,
        },
        audioContext(),
      )
    } catch (failure) {
      fail(failure)
    }
  }

  function changeVolume(value: number) {
    setVolume(value)
    if (gain.current && context.current) {
      gain.current.gain.setTargetAtTime(value, context.current.currentTime, 0.015)
    }
  }

  return {
    take,
    takeVersion,
    duration,
    position,
    excerpt,
    phase,
    microphone,
    microphoneActive: microphone === 'opening' || microphone === 'ready' || microphone === 'muted',
    playbackError,
    microphoneError,
    volume,
    latencyMs,
    setLatencyMs,
    changeVolume,
    play,
    pause,
    seek,
    stop,
    toggleMicrophone,
    clearTake: () => {
      take.clear()
      setTakeVersion(take.version())
    },
  }
}
