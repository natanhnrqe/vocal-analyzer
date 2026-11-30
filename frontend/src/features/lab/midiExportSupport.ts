import type { NoteEvent } from '../../types/analysis'

/** A exportação só faz sentido quando a análise produziu ao menos uma nota. */
export function canExportMidi(notes: readonly NoteEvent[] | null | undefined): boolean {
  return Boolean(notes && notes.length > 0)
}

/** Rótulo do botão, incluindo o estado de carregamento. */
export function midiExportLabel(exporting: boolean): string {
  return exporting ? 'Exportando MIDI…' : 'Exportar MIDI'
}

/** Dispara o download de um Blob MIDI sem manter arquivos temporários. */
export function saveMidiBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}
