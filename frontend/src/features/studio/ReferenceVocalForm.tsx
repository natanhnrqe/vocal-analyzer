import { useEffect, useState, type FormEvent } from 'react'
import {
  getReferenceExtractionConfig,
  type ReferenceVocalSource,
} from '../../services/api/references'

interface ReferenceVocalFormProps {
  busy: boolean
  hasSequence: boolean
  onPrepare: (
    source: ReferenceVocalSource,
    file: File | undefined,
    replaceNotes: boolean,
  ) => Promise<void>
  onClose: () => void
}

export function ReferenceVocalForm({
  busy,
  hasSequence,
  onPrepare,
  onClose,
}: ReferenceVocalFormProps) {
  const [separation, setSeparation] = useState<'loading' | 'available' | 'unavailable' | 'error'>(
    'loading',
  )
  const [source, setSource] = useState<ReferenceVocalSource | ''>('')
  const [vocal, setVocal] = useState<File>()
  const [replaceNotes, setReplaceNotes] = useState(false)

  useEffect(() => {
    let active = true
    void getReferenceExtractionConfig().then(
      (result) => {
        if (active) setSeparation(result.separation_available ? 'available' : 'unavailable')
      },
      () => {
        if (active) setSeparation('error')
      },
    )
    return () => {
      active = false
    }
  }, [])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!source || busy || (source === 'stem' && !vocal)) return
    void onPrepare(source, source === 'stem' ? vocal : undefined, hasSequence && replaceNotes)
  }

  return (
    <form className="studio-guide-form" onSubmit={submit} aria-label="Preparar voz guia">
      <div className="studio-guide-form__fields">
        <label className="field">
          <span>Origem da voz guia</span>
          <select
            value={source}
            onChange={(event) => setSource(event.currentTarget.value as ReferenceVocalSource | '')}
            disabled={busy}
            required
          >
            <option value="">Selecione uma opção</option>
            <option value="separate" disabled={separation !== 'available'}>
              Separar a voz da música
            </option>
            <option value="stem">Enviar faixa vocal isolada</option>
            <option value="track">O áudio da música já contém só voz</option>
          </select>
        </label>
        {source === 'stem' && (
          <label className="field">
            <span>Arquivo da faixa vocal</span>
            <input
              type="file"
              accept=".wav,.mp3,.flac,.ogg,.m4a,.aac,audio/*"
              required
              disabled={busy}
              onChange={(event) => setVocal(event.currentTarget.files?.[0])}
            />
          </label>
        )}
      </div>
      {separation === 'unavailable' && (
        <p>Para separar uma música automaticamente, configure o Demucs no servidor.</p>
      )}
      {separation === 'error' && (
        <p>Não foi possível consultar a disponibilidade da separação automática.</p>
      )}
      {source === 'stem' && (
        <p>Use a mesma versão e a mesma duração da música, incluindo o silêncio inicial e final.</p>
      )}
      {hasSequence && (
        <label className="studio-guide-form__replace">
          <input
            type="checkbox"
            disabled={busy}
            checked={replaceNotes}
            onChange={(event) => setReplaceNotes(event.currentTarget.checked)}
          />
          Gerar novas notas e substituir a sequência atual
        </label>
      )}
      <div className="studio-guide-form__actions">
        <button
          className="studio-action studio-action--primary"
          type="submit"
          disabled={busy || !source || (source === 'stem' && !vocal)}
        >
          {busy
            ? 'Analisando voz…'
            : hasSequence && !replaceNotes
              ? 'Gerar apenas o contorno'
              : 'Analisar voz e notas'}
        </button>
        <button className="studio-action" type="button" disabled={busy} onClick={onClose}>
          Fechar
        </button>
      </div>
    </form>
  )
}
