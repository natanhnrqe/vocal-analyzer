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
  stop: () => void
}

interface CaptureCallbacks {
  onReady: () => void
  onEvents: (events: LiveEvent[]) => void
  onFailure: (error: unknown) => void
  onDiagnostics?: (snapshot: SessionDiagnosticsSnapshot) => void
}

let nextSessionId = 0

export function openLiveCapture(maxHz: LiveMaxHz, callbacks: CaptureCallbacks): LiveCapture {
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
  const context = new AudioContext()
  let stream: MediaStream | null = null
  let track: MediaStreamTrack | null = null
  let worklet: AudioWorkletNode | null = null
  let source: MediaStreamAudioSourceNode | null = null
  let worker: Worker | null = null
  let origin: number | null = null
  let timeout: ReturnType<typeof setTimeout> | undefined
  let closed = false
  let lastDiagnosticsLog = 0

  function stop() {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    context.onstatechange = null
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
    if (context.state !== 'closed') void context.close().catch(() => {})
  }

  function fail(error: unknown) {
    if (closed) return
    stop()
    callbacks.onFailure(error)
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
    track.onended = () => fail(new Error('O microfone foi desconectado.'))
    if (track.readyState === 'ended') throw new Error('O microfone foi desconectado.')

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
      node.port.postMessage({ type: 'mute', muted: track?.muted ?? false })
    }

    track.onmute = updateMute
    track.onunmute = updateMute
    node.port.onmessage = ({ data }: MessageEvent<number>) => {
      if (closed || origin !== null) return
      origin = data
      clearTimeout(timeout)
      callbacks.onReady()
    }
    const disrupted = () =>
      fail(new Error('A captura foi interrompida. Inicie o monitor novamente.'))
    node.onprocessorerror = disrupted
    receiver.onerror = disrupted
    receiver.onmessageerror = disrupted
    context.onstatechange = () => {
      if (origin !== null && context.state !== 'running') disrupted()
    }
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
      callbacks.onEvents(data.events)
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
    stop,
  }
}
