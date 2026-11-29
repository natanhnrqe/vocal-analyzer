export interface LabAudio {
  blob: Blob
  name: string
  durationSeconds: number
}

export interface AudioLimits {
  maxBytes: number
  maxSeconds: number
}

export const WAV_HEADER_BYTES = 44
export const PCM_BYTES_PER_SAMPLE = 2

export function encodeMonoWav(chunks: Float32Array[], sampleRate: number): LabAudio {
  const sampleCount = chunks.reduce((total, chunk) => total + chunk.length, 0)
  if (!sampleCount) {
    throw new Error('A gravação ficou vazia. Grave por alguns segundos e tente novamente.')
  }

  const dataBytes = sampleCount * PCM_BYTES_PER_SAMPLE
  const buffer = new ArrayBuffer(WAV_HEADER_BYTES + dataBytes)
  const view = new DataView(buffer)
  view.setUint32(0, 0x52494646) // RIFF
  view.setUint32(4, buffer.byteLength - 8, true)
  view.setUint32(8, 0x57415645) // WAVE
  view.setUint32(12, 0x666d7420) // fmt
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * PCM_BYTES_PER_SAMPLE, true)
  view.setUint16(32, PCM_BYTES_PER_SAMPLE, true)
  view.setUint16(34, 16, true)
  view.setUint32(36, 0x64617461) // data
  view.setUint32(40, dataBytes, true)

  let offset = WAV_HEADER_BYTES
  for (const chunk of chunks) {
    for (const sample of chunk) {
      const pcm = Math.round(Math.max(-1, Math.min(1, sample)) * 32768)
      view.setInt16(offset, Math.min(32767, pcm), true)
      offset += PCM_BYTES_PER_SAMPLE
    }
  }

  return {
    blob: new Blob([buffer], { type: 'audio/wav' }),
    name: 'Gravação do microfone.wav',
    durationSeconds: sampleCount / sampleRate,
  }
}

export async function importWav(file: File, limits: AudioLimits): Promise<LabAudio> {
  if (file.size > limits.maxBytes) {
    throw new Error('O arquivo ultrapassa o tamanho máximo exibido na área de áudio.')
  }
  if (file.size === 0) {
    throw new Error('O arquivo está vazio.')
  }
  const buffer = await file.arrayBuffer()
  const header = new DataView(buffer)
  if (
    buffer.byteLength < 12 ||
    header.getUint32(0) !== 0x52494646 ||
    header.getUint32(8) !== 0x57415645
  ) {
    throw new Error('Selecione um arquivo WAV válido.')
  }

  let decoded: AudioBuffer
  try {
    // A decodificação confirma que o navegador pode reproduzir o arquivo.
    decoded = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(buffer)
  } catch {
    throw new Error('O navegador não conseguiu decodificar este WAV.')
  }
  if (decoded.numberOfChannels > 2 || decoded.duration <= 0) {
    throw new Error('Selecione um WAV com áudio mono ou estéreo.')
  }
  if (decoded.duration > limits.maxSeconds + 1 / decoded.sampleRate) {
    throw new Error(`O áudio deve ter até ${limits.maxSeconds} segundos.`)
  }
  return { blob: file, name: file.name, durationSeconds: decoded.duration }
}
