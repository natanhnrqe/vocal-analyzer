import processorUrl from './pcmCapture.worklet.js?url&no-inline'
import {
  encodeMonoWav,
  PCM_BYTES_PER_SAMPLE,
  WAV_HEADER_BYTES,
  type AudioLimits,
  type LabAudio,
} from './wav'

interface MicrophoneRecording {
  result: Promise<LabAudio>
  stop: () => void
}

export async function captureMicrophone(
  limits: AudioLimits,
  signal: AbortSignal,
): Promise<MicrophoneRecording> {
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined') {
    throw new Error(
      'Abra o laboratório em localhost ou HTTPS em um navegador com acesso ao microfone.',
    )
  }

  const context = new AudioContext()
  let stream: MediaStream | undefined
  let track: MediaStreamTrack | undefined
  let source: MediaStreamAudioSourceNode | undefined
  let node: AudioWorkletNode | undefined
  let stopTimer: ReturnType<typeof setTimeout> | undefined
  let fail: ((error: unknown) => void) | undefined

  function release() {
    clearTimeout(stopTimer)
    signal.removeEventListener('abort', onAbort)
    track?.removeEventListener('ended', onTrackEnded)
    stream?.getTracks().forEach((item) => item.stop())
    source?.disconnect()
    node?.disconnect()
    node?.port.close()
    if (context.state !== 'closed') void context.close().catch(() => {})
  }

  function onAbort() {
    fail?.(signal.reason)
    release()
  }

  function onTrackEnded() {
    fail?.(new Error('O microfone foi desconectado durante a gravação.'))
  }

  signal.addEventListener('abort', onAbort, { once: true })
  try {
    if (!context.audioWorklet)
      throw new Error('Este navegador não oferece captura WAV por AudioWorklet.')
    const resumed = context.resume()
    // A permissão do microfone pode demorar, enquanto o contexto já pode falhar.
    void resumed.catch(() => {})
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    })
    signal.throwIfAborted()
    track = stream.getAudioTracks()[0]
    const settings = track.getSettings()
    if (settings.echoCancellation || settings.noiseSuppression || settings.autoGainControl) {
      throw new Error('O navegador manteve efeitos ativos no microfone. Tente outro dispositivo.')
    }

    await resumed
    await context.audioWorklet.addModule(processorUrl)
    signal.throwIfAborted()
    const sampleRate = context.sampleRate
    const maxSamples = Math.floor(
      Math.min(
        limits.maxSeconds * sampleRate,
        (limits.maxBytes - WAV_HEADER_BYTES) / PCM_BYTES_PER_SAMPLE,
      ),
    )
    source = context.createMediaStreamSource(stream)
    const recorder = new AudioWorkletNode(context, 'pcm-capture', {
      channelCount: 1,
      channelCountMode: 'explicit',
      processorOptions: { maxSamples },
    })
    node = recorder
    const chunks: Float32Array[] = []
    const result = new Promise<void>((resolve, reject) => {
      fail = reject
      recorder.port.onmessage = ({ data }: MessageEvent<Float32Array | 'done'>) => {
        if (data === 'done') resolve()
        else chunks.push(data)
      }
      recorder.onprocessorerror = () => reject(new Error('A captura de áudio foi interrompida.'))
    })
    track.addEventListener('ended', onTrackEnded)
    if (track.readyState === 'ended') onTrackEnded()
    source.connect(recorder)
    // O worklet não escreve na saída, então não há retorno do microfone.
    recorder.connect(context.destination)

    return {
      result: result.finally(release).then(() => encodeMonoWav(chunks, sampleRate)),
      stop() {
        recorder.port.postMessage('stop')
        stopTimer = setTimeout(
          () => fail?.(new Error('O navegador não finalizou a gravação.')),
          2000,
        )
      },
    }
  } catch (error) {
    release()
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      throw new Error(
        'Permita o acesso ao microfone nas configurações do navegador e tente novamente.',
      )
    }
    if (error instanceof DOMException && error.name === 'NotFoundError') {
      throw new Error('Nenhum microfone foi encontrado.')
    }
    throw error
  }
}
