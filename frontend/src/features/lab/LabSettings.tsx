import type { PitchAnalysisConfig } from '../../types/analysis'
import { formatNumber } from './format'
import { REFERENCE_NOTES, midiToFrequency, positiveNumber } from './pitchSummary'

export type ReferenceChoice = '' | 'manual' | keyof typeof REFERENCE_NOTES

interface ReferencePanelProps {
  choice: ReferenceChoice
  manualHz: string
  onChoice: (value: ReferenceChoice) => void
  onManualHz: (value: string) => void
}

export function ReferencePanel({ choice, manualHz, onChoice, onManualHz }: ReferencePanelProps) {
  const manual = choice === 'manual'
  const invalid = manual && manualHz !== '' && positiveNumber(manualHz) === null
  const presetHz = choice && choice !== 'manual' ? midiToFrequency(REFERENCE_NOTES[choice]) : null

  return (
    <section className="lab-panel" aria-labelledby="reference-title">
      <div className="lab-panel-heading">
        <h2 id="reference-title">Referência musical</h2>
      </div>
      <div className="lab-fields">
        <label>
          Nota esperada
          <select
            value={choice}
            onChange={(event) => onChoice(event.target.value as ReferenceChoice)}
          >
            <option value="">Sem referência</option>
            {Object.keys(REFERENCE_NOTES).map((note) => (
              <option key={note}>{note}</option>
            ))}
            <option value="manual">Frequência manual</option>
          </select>
        </label>
        <label>
          Frequência (Hz)
          {manual ? (
            <input
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              value={manualHz}
              placeholder="Ex. 440"
              aria-invalid={invalid}
              aria-describedby={invalid ? 'reference-error' : undefined}
              onChange={(event) => onManualHz(event.target.value)}
            />
          ) : (
            <input
              type="text"
              value={presetHz === null ? '' : formatNumber(presetHz)}
              placeholder="—"
              readOnly
            />
          )}
        </label>
      </div>
      {invalid && (
        <p className="lab-field-error" id="reference-error">
          Informe uma frequência positiva.
        </p>
      )}
      <p className="lab-hint">Usada na comparação após a análise.</p>
    </section>
  )
}

interface PitchSettingsProps {
  config: PitchAnalysisConfig | null
  fmin: string
  fmax: number | null
  disabled: boolean
  onFmin: (value: string) => void
  onFmax: (value: number) => void
}

export function PitchSettings({
  config,
  fmin,
  fmax,
  disabled,
  onFmin,
  onFmax,
}: PitchSettingsProps) {
  return (
    <section className="lab-panel" aria-labelledby="settings-title">
      <div className="lab-panel-heading">
        <h2 id="settings-title">Faixa de análise</h2>
      </div>
      <div className="lab-fields">
        <label>
          fmin (Hz)
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            required
            value={fmin}
            disabled={disabled}
            onChange={(event) => onFmin(event.target.value)}
          />
        </label>
        <label>
          fmax (Hz)
          <select
            value={fmax ?? ''}
            disabled={disabled}
            onChange={(event) => onFmax(Number(event.target.value))}
          >
            {config?.fmax_options_hz.map((value) => (
              <option key={value} value={value}>
                {value} Hz
              </option>
            ))}
          </select>
        </label>
      </div>
      {config && (
        <p className="lab-hint">
          Padrão do pYIN: {config.fmin_hz}–{config.fmax_hz} Hz.
        </p>
      )}
    </section>
  )
}
