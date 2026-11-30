import type { LabAudio } from '../../audio/wav'
import { downloadBlob } from '../../utils/download.ts'

export interface AudioExportStatus {
  tone: 'positive' | 'negative'
  text: string
}

export interface AudioExportFeedback {
  audio: LabAudio
  status: AudioExportStatus
}

const FALLBACK_EXTENSIONS: Record<LabAudio['format'], string> = {
  WAV: 'wav',
  MP3: 'mp3',
  FLAC: 'flac',
  OGG: 'ogg',
  M4A: 'm4a',
  AAC: 'aac',
}

/** O download só faz sentido quando há um áudio válido e não vazio. */
export function canExportAudio(audio: LabAudio | null | undefined): audio is LabAudio {
  return Boolean(audio && audio.blob.size > 0)
}

/** Rótulo do botão, indicando o formato original que será baixado. */
export function audioExportLabel(audio: LabAudio | null | undefined): string {
  return audio ? `Baixar áudio original (${audio.format})` : 'Baixar áudio original'
}

/**
 * Preserva o nome e a extensão recebidos. O nome de reserva só é usado quando o
 * áudio não tem nome, para não renomear nem converter um arquivo importado.
 */
export function audioExportFilename(audio: LabAudio): string {
  if (audio.name.length > 0) return audio.name
  return `audio-original.${FALLBACK_EXTENSIONS[audio.format]}`
}

/** Baixa o Blob já existente, sem recriar, reencodar ou converter o áudio. */
export function saveAudioBlob(blob: Blob, filename: string): void {
  downloadBlob(blob, filename)
}

/** Só exibe a confirmação do áudio atual; substituir o áudio limpa o estado visual. */
export function audioExportStatus(
  feedback: AudioExportFeedback | null,
  audio: LabAudio,
): AudioExportStatus | null {
  return feedback?.audio === audio ? feedback.status : null
}
