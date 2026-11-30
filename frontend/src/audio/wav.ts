export type AudioFormat = 'WAV' | 'MP3' | 'FLAC' | 'OGG' | 'M4A' | 'AAC'

export interface LabAudio {
  blob: Blob
  name: string
  format: AudioFormat
  durationSeconds: number
}

export interface AudioLimits {
  maxBytes: number
  maxSeconds: number
}

export const WAV_HEADER_BYTES = 44
export const PCM_BYTES_PER_SAMPLE = 2
export const AUDIO_ACCEPT =
  '.wav,.wave,.mp3,.flac,.ogg,.oga,.m4a,.aac,' +
  'audio/wav,audio/x-wav,audio/wave,audio/mpeg,audio/mp3,' +
  'audio/flac,audio/x-flac,audio/ogg,audio/mp4,audio/x-m4a,audio/aac'

function matches(bytes: Uint8Array, offset: number, signature: string): boolean {
  if (bytes.length < offset + signature.length) return false
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[offset + index] !== signature.charCodeAt(index)) return false
  }
  return true
}

/** Identifica o formato pelo conteúdo, sem confiar na extensão ou no MIME. */
export function detectAudioFormat(buffer: ArrayBuffer): AudioFormat | null {
  const bytes = new Uint8Array(buffer)

  if ((matches(bytes, 0, 'RIFF') || matches(bytes, 0, 'RF64')) && matches(bytes, 8, 'WAVE')) {
    return 'WAV'
  }
  if (matches(bytes, 0, 'fLaC')) return 'FLAC'
  if (matches(bytes, 0, 'OggS')) return 'OGG'
  if (matches(bytes, 4, 'ftyp')) return 'M4A'
  if (matches(bytes, 0, 'ID3')) return 'MP3'
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
    if ((bytes[1] & 0x06) !== 0) return 'MP3'
    if ((bytes[1] & 0xf6) === 0xf0) return 'AAC'
  }
  return null
}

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
    format: 'WAV',
    durationSeconds: sampleCount / sampleRate,
  }
}

export async function importAudio(file: File, limits: AudioLimits): Promise<LabAudio> {
  if (file.size > limits.maxBytes) {
    throw new Error('O arquivo ultrapassa o tamanho máximo exibido na área de áudio.')
  }
  if (file.size === 0) {
    throw new Error('O arquivo está vazio.')
  }
  const buffer = await file.arrayBuffer()
  const format = detectAudioFormat(buffer)
  if (!format) {
    throw new Error('Selecione um arquivo WAV, MP3, FLAC, OGG ou M4A/AAC válido.')
  }

  let decoded: AudioBuffer
  try {
    // A decodificação confirma que o navegador pode reproduzir o arquivo.
    decoded = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(buffer)
  } catch {
    throw new Error('O navegador não conseguiu decodificar este arquivo de áudio.')
  }
  if (decoded.numberOfChannels > 2 || decoded.duration <= 0) {
    throw new Error('Selecione um áudio mono ou estéreo.')
  }
  if (decoded.duration > limits.maxSeconds + 1 / decoded.sampleRate) {
    throw new Error(`O áudio deve ter até ${limits.maxSeconds} segundos.`)
  }
  return { blob: file, name: file.name, format, durationSeconds: decoded.duration }
}
