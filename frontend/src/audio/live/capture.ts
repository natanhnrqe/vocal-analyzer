import { openUnprocessedMicrophone } from '../microphoneInput'
import type { SessionDiagnosticsSnapshot } from './diagnostics'
import workletUrl from './pcmStream.worklet.js?url&no-inline'
import {
  BLOCK_SECONDS,
  CAPTURE_BUFFERS,
  type LiveEvent,
  type LiveMaxHz,
  type WorkerCommand,
  type WorkerUpdate,
} from './protocol'

interface LiveCapture {
  timeSeconds: () => number
  setPaused: (paused: boolean) => void
  stop: () => void
}

interface CaptureCallbacks {
  onReady: (inputLatencySeconds: number) => void
  onEvents: (events: LiveEvent[], contextOriginSeconds: number) => void
  onMute?: (muted: boolean) => void
  onFailure: (error: unknown) => void
  onDiagnostics?: (snapshot: SessionDiagnosticsSnapshot) => void
}

let nextSessionId = 0

export function openLiveCapture(
  maxHz: LiveMaxHz,
  callbacks: CaptureCallbacks,
  sharedContext?: AudioContext,
): LiveCapture {
  if (
    !navigator.mediaDevices?.getUserMedia ||
    typeof AudioContext === 'undefined' ||
    typeof AudioWorkletNode === 'undefined' ||
    typeof Worker === 'undefined'
  ) {
    throw new Error('Abra o monitor em localhost ou HTTPS em um navegador com suporte a Web Audio.')
  }

  const sessionId = ++nextSessionId
  const diagnostics =
    typeof location !== 'undefined' &&
    new URLSearchParams(location.search).get('liveDiagnostics') === '1'
  const context = sharedContext ?? new AudioContext()
  let stream: MediaStream | null = null
  let track: MediaStreamTrack | null = null
  let worklet: AudioWorkletNode | null = null
  let source: MediaStreamAudioSourceNode | null = null
  let worker: Worker | null = null
  let origin: number | null = null
  let timeout: ReturnType<typeof setTimeout> | undefined
  let closed = false
  let paused = false
  let lastDiagnosticsLog = 0

  function updateWorkletMute() {
    worklet?.port.postMessage({ type: 'mute', muted: paused || (track?.muted ?? false) })
  }

  function setPaused(next: boolean) {
    if (closed || next === paused) return
    paused = next
    updateWorkletMute()
  }

  function stop() {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    context.removeEventListener('statechange', handleContextState)
    if (track) {
      track.onended = null
      track.onmute = null
      track.onunmute = null
    }
    stream?.getTracks().forEach((item) => item.stop())
    source?.disconnect()
    worklet?.disconnect()
    worklet?.port.close()
    worker?.terminate()
    if (!sharedContext && context.state !== 'closed') void context.close().catch(() => {})
  }

  function fail(error: unknown) {
    if (closed) return
    stop()
    callbacks.onFailure(error)
  }

  const disrupted = () =>
    fail(new Error('A captura foi interrompida. Ative o microfone novamente.'))

  function handleContextState() {
    if (origin !== null && context.state !== 'running') disrupted()
  }

  async function initialize() {
    if (!context.audioWorklet) throw new Error('Este navegador não oferece AudioWorklet.')
    const resumed = context.resume()
    void resumed.catch(() => {})
    stream = await openUnprocessedMicrophone()
    if (closed) {
      stream.getTracks().forEach((item) => item.stop())
      return
    }

    track = stream.getAudioTracks()[0]
    if (!track || track.readyState === 'ended') throw new Error('O microfone foi desconectado.')
    track.onended = () => fail(new Error('O microfone foi desconectado.'))

    timeout = setTimeout(() => fail(new Error('O monitor não conseguiu iniciar a captura.')), 10000)
    await Promise.all([resumed, context.audioWorklet.addModule(workletUrl)])
    if (closed) return
    const input = context.createMediaStreamSource(stream)
    const node = new AudioWorkletNode(context, 'pcm-stream', {
      channelCount: 1,
      channelCountMode: 'explicit',
      processorOptions: {
        sessionId,
        blockLength: Math.round(context.sampleRate * BLOCK_SECONDS),
        buffers: CAPTURE_BUFFERS,
      },
    })
    source = input
    worklet = node
    const receiver = new Worker(new URL('./pitch.worker.ts', import.meta.url), { type: 'module' })
    worker = receiver
    const channel = new MessageChannel()

    function updateMute() {
      const muted = track?.muted ?? false
      updateWorkletMute()
      if (origin !== null) callbacks.onMute?.(muted)
    }

    track.onmute = updateMute
    track.onunmute = updateMute
    node.port.onmessage = ({ data }: MessageEvent<number>) => {
      if (closed || origin !== null) return
      origin = data
      clearTimeout(timeout)
      const settings = track?.getSettings() as
        (MediaTrackSettings & { latency?: number }) | undefined
      const latency = settings?.latency ?? 0
      callbacks.onReady(Number.isFinite(latency) && latency > 0 ? latency : 0)
      if (track?.muted) callbacks.onMute?.(true)
    }
    node.onprocessorerror = disrupted
    receiver.onerror = disrupted
    receiver.onmessageerror = disrupted
    context.addEventListener('statechange', handleContextState)
    receiver.onmessage = ({ data }: MessageEvent<WorkerUpdate>) => {
      if (closed || data.sessionId !== sessionId) return
      if (data.type === 'ready') {
        input.connect(node)
        // The processor leaves its output silent.
        node.connect(context.destination)
        return
      }
      if (data.diagnostics) {
        callbacks.onDiagnostics?.(data.diagnostics)
        const now = performance.now()
        if (now - lastDiagnosticsLog >= 1000) {
          lastDiagnosticsLog = now
          console.info('[live-pitch] diagnostics', data.diagnostics)
        }
      }
      if (origin !== null && !paused) callbacks.onEvents(data.events, origin / context.sampleRate)
      const ack: WorkerCommand = { type: 'ack', sessionId, firstSample: data.firstSample }
      receiver.postMessage(ack)
    }

    node.port.postMessage({ type: 'connect', port: channel.port1 }, [channel.port1])
    updateMute()
    const start: WorkerCommand = {
      type: 'start',
      sessionId,
      sourceRate: context.sampleRate,
      maxHz,
      diagnostics,
      port: channel.port2,
    }
    receiver.postMessage(start, [channel.port2])
  }

  void initialize().catch(fail)
  return {
    timeSeconds: () =>
      origin === null ? 0 : Math.max(0, context.currentTime - origin / context.sampleRate),
    setPaused,
    stop,
  }
}
