import type {
  ReferenceImportInput,
  ReferenceMetadataPatch,
  ReferenceNoteSequence,
  ReferenceTrackDetail,
  ReferenceTrackList,
} from '../../types/reference'
import { apiRequest } from './client.ts'

const REFERENCES_PATH = '/references'
const IMPORT_TIMEOUT_MS = 120_000

export function listReferences(): Promise<ReferenceTrackList> {
  return apiRequest<ReferenceTrackList>(REFERENCES_PATH)
}

export function getReference(id: string): Promise<ReferenceTrackDetail> {
  return apiRequest<ReferenceTrackDetail>(`${REFERENCES_PATH}/${encodeURIComponent(id)}`)
}

export function getReferenceNotes(id: string): Promise<ReferenceNoteSequence> {
  return apiRequest<ReferenceNoteSequence>(
    `${REFERENCES_PATH}/${encodeURIComponent(id)}/notes`,
  )
}

export async function createReference(
  input: ReferenceImportInput,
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
    { method: 'POST', body: form },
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

function appendOptional(form: FormData, field: string, value: string | number | null | undefined) {
  if (value === null || value === undefined) return
  const text = typeof value === 'number' ? String(value) : value.trim()
  if (text) form.append(field, text)
}
