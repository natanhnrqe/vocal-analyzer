import type { ComparisonRequestOptions, ComparisonResult } from '../../types/comparison'
import type {
  ReferenceImportInput,
  ReferenceMetadataPatch,
  ReferenceNotePatch,
  ReferenceNoteSequence,
  ReferencePitchTrajectory,
  ReferenceStatus,
  ReferenceTrackDetail,
  ReferenceTrackList,
} from '../../types/reference'
import type { VocalTakeCreate, VocalTakeDetail, VocalTakeList } from '../../types/take'
import { getApiBaseUrl } from '../../utils/env.ts'
import { apiRequest } from './client.ts'

const REFERENCES_PATH = '/references'
const IMPORT_TIMEOUT_MS = 120_000
const EXTRACTION_TIMEOUT_MS = 900_000
const COMPARISON_TIMEOUT_MS = 180_000
const TAKES_TIMEOUT_MS = 60_000

export interface ReferenceRequestOptions {
  signal?: AbortSignal
}

export function listReferences(options: ReferenceRequestOptions = {}): Promise<ReferenceTrackList> {
  return apiRequest<ReferenceTrackList>(REFERENCES_PATH, { signal: options.signal })
}

export function getReference(
  id: string,
  options: ReferenceRequestOptions = {},
): Promise<ReferenceTrackDetail> {
  return apiRequest<ReferenceTrackDetail>(`${REFERENCES_PATH}/${encodeURIComponent(id)}`, {
    signal: options.signal,
  })
}

export function getReferenceNotes(
  id: string,
  options: ReferenceRequestOptions = {},
): Promise<ReferenceNoteSequence> {
  return apiRequest<ReferenceNoteSequence>(`${REFERENCES_PATH}/${encodeURIComponent(id)}/notes`, {
    signal: options.signal,
  })
}

/** Trajetória vocal contínua; `null` para referências sem contorno persistido. */
export function getReferencePitchTrajectory(
  id: string,
  options: ReferenceRequestOptions = {},
): Promise<ReferencePitchTrajectory | null> {
  return apiRequest<ReferencePitchTrajectory | null>(
    `${REFERENCES_PATH}/${encodeURIComponent(id)}/pitch-trajectory`,
    { signal: options.signal },
  )
}

export function getReferenceStatus(
  id: string,
  options: ReferenceRequestOptions = {},
): Promise<ReferenceStatus> {
  return apiRequest<ReferenceStatus>(`${REFERENCES_PATH}/${encodeURIComponent(id)}/status`, {
    signal: options.signal,
  })
}

export function cancelReferenceProcessing(
  id: string,
  options: ReferenceRequestOptions = {},
): Promise<ReferenceStatus> {
  return apiRequest<ReferenceStatus>(`${REFERENCES_PATH}/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
    signal: options.signal,
  })
}

export async function createReference(
  input: ReferenceImportInput,
  options: ReferenceRequestOptions = {},
): Promise<ReferenceTrackDetail> {
  const form = new FormData()
  form.append('audio', input.audio)
  form.append('title', input.title)
  appendOptional(form, 'artist', input.artist)
  appendOptional(form, 'bpm', input.bpm)
  appendOptional(form, 'key_signature', input.keySignature)
  appendOptional(form, 'time_signature', input.timeSignature)

  return apiRequest<ReferenceTrackDetail>(
    REFERENCES_PATH,
    { method: 'POST', body: form, signal: options.signal },
    IMPORT_TIMEOUT_MS,
  )
}

export function updateReference(
  id: string,
  patch: ReferenceMetadataPatch,
): Promise<ReferenceTrackDetail> {
  return apiRequest<ReferenceTrackDetail>(`${REFERENCES_PATH}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
}

export async function deleteReference(id: string): Promise<void> {
  await apiRequest<void>(`${REFERENCES_PATH}/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

export function referenceAudioUrl(id: string): string {
  return `${getApiBaseUrl()}${REFERENCES_PATH}/${encodeURIComponent(id)}/audio`
}

function takesPath(referenceId: string, takeId?: string): string {
  const base = `${REFERENCES_PATH}/${encodeURIComponent(referenceId)}/takes`
  return takeId ? `${base}/${encodeURIComponent(takeId)}` : base
}

export function listReferenceTakes(referenceId: string): Promise<VocalTakeList> {
  return apiRequest<VocalTakeList>(takesPath(referenceId), {}, TAKES_TIMEOUT_MS)
}

export function getReferenceTake(referenceId: string, takeId: string): Promise<VocalTakeDetail> {
  return apiRequest<VocalTakeDetail>(takesPath(referenceId, takeId), {}, TAKES_TIMEOUT_MS)
}

export function createReferenceTake(
  referenceId: string,
  input: VocalTakeCreate,
): Promise<VocalTakeDetail> {
  return apiRequest<VocalTakeDetail>(
    takesPath(referenceId),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
    TAKES_TIMEOUT_MS,
  )
}

export async function deleteReferenceTake(referenceId: string, takeId: string): Promise<void> {
  await apiRequest<void>(takesPath(referenceId, takeId), { method: 'DELETE' }, TAKES_TIMEOUT_MS)
}

export async function importReferenceMidi(id: string, midi: File): Promise<ReferenceTrackDetail> {
  const form = new FormData()
  form.append('midi', midi)
  return apiRequest<ReferenceTrackDetail>(
    `${REFERENCES_PATH}/${encodeURIComponent(id)}/notes/midi`,
    { method: 'POST', body: form },
    IMPORT_TIMEOUT_MS,
  )
}

export type ReferenceVocalSource = 'track' | 'separate' | 'stem'

export function getReferenceExtractionConfig(): Promise<{ separation_available: boolean }> {
  return apiRequest(`${REFERENCES_PATH}/extraction-config`)
}

export function extractReferenceNotes(
  id: string,
  source: ReferenceVocalSource = 'track',
  vocal?: File,
  options: ReferenceRequestOptions = {},
): Promise<ReferenceTrackDetail> {
  return analyzeReferenceVocal(id, 'notes/extract', source, vocal, options)
}

export function extractReferencePitchTrajectory(
  id: string,
  source: ReferenceVocalSource = 'track',
  vocal?: File,
  options: ReferenceRequestOptions = {},
): Promise<ReferencePitchTrajectory> {
  return analyzeReferenceVocal(id, 'pitch-trajectory', source, vocal, options)
}

function analyzeReferenceVocal<T>(
  id: string,
  endpoint: 'notes/extract' | 'pitch-trajectory',
  source: ReferenceVocalSource,
  vocal?: File,
  options: ReferenceRequestOptions = {},
): Promise<T> {
  const query = source === 'track' ? '' : `?source=${source}`
  const body = vocal ? new FormData() : undefined
  if (vocal) body?.append('vocal', vocal)
  return apiRequest<T>(
    `${REFERENCES_PATH}/${encodeURIComponent(id)}/${endpoint}${query}`,
    { method: 'POST', body, signal: options.signal },
    EXTRACTION_TIMEOUT_MS,
  )
}

export function updateReferenceNote(
  id: string,
  noteId: string,
  patch: ReferenceNotePatch,
): Promise<ReferenceTrackDetail> {
  return apiRequest<ReferenceTrackDetail>(
    `${REFERENCES_PATH}/${encodeURIComponent(id)}/notes/${encodeURIComponent(noteId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
  )
}

export function deleteReferenceNote(id: string, noteId: string): Promise<ReferenceTrackDetail> {
  return apiRequest<ReferenceTrackDetail>(
    `${REFERENCES_PATH}/${encodeURIComponent(id)}/notes/${encodeURIComponent(noteId)}`,
    { method: 'DELETE' },
  )
}

export function reviewReferenceNotes(id: string): Promise<ReferenceTrackDetail> {
  return apiRequest<ReferenceTrackDetail>(
    `${REFERENCES_PATH}/${encodeURIComponent(id)}/notes/review`,
    { method: 'POST' },
  )
}

export async function compareReferencePerformance(
  id: string,
  audio: Blob,
  options: ComparisonRequestOptions = {},
): Promise<ComparisonResult> {
  const query = new URLSearchParams()
  if (options.voice !== undefined) query.set('voice', String(options.voice))
  if (options.startSeconds !== undefined) query.set('start_seconds', String(options.startSeconds))
  const suffix = query.size ? '?' + query.toString() : ''
  const form = new FormData()
  form.append('audio', audio, audioName(audio))
  return apiRequest<ComparisonResult>(
    `${REFERENCES_PATH}/${encodeURIComponent(id)}/compare${suffix}`,
    { method: 'POST', body: form },
    COMPARISON_TIMEOUT_MS,
  )
}

function audioName(audio: Blob): string {
  if (audio instanceof File) return audio.name
  const extension = audio.type.includes('wav') ? 'wav' : 'audio'
  return `execucao.${extension}`
}

function appendOptional(form: FormData, field: string, value: string | number | null | undefined) {
  if (value === null || value === undefined) return
  const text = typeof value === 'number' ? String(value) : value.trim()
  if (text) form.append(field, text)
}
