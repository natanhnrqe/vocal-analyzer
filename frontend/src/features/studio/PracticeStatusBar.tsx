import type { ReactNode } from 'react'
import { practiceStatusChips, type PracticeStatusInput } from './practiceStatus.ts'

interface PracticeStatusBarProps {
  status: PracticeStatusInput
  detail?: string | null
  hint?: string | null
  action?: ReactNode
}

/** Faixa compacta de estados; continua dentro do editor e do transporte atuais. */
export function PracticeStatusBar({ status, detail, hint, action }: PracticeStatusBarProps) {
  const chips = practiceStatusChips(status)
  return (
    <div className="studio-practice-states" aria-label="Estado da prática" role="status">
      <div className="studio-practice-states__chips">
        {chips.map((chip) => (
          <span key={chip.id} className={`studio-practice-states__chip is-${chip.tone}`}>
            {chip.label}
          </span>
        ))}
      </div>
      {detail && <p className="studio-practice-states__detail">{detail}</p>}
      {hint && <p className="studio-practice-states__hint">{hint}</p>}
      {action && <div className="studio-practice-states__actions">{action}</div>}
    </div>
  )
}
