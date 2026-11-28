import './StatusBadge.css'

export type StatusTone = 'positive' | 'negative' | 'neutral'

interface StatusBadgeProps {
  tone: StatusTone
  label: string
}

export function StatusBadge({ tone, label }: StatusBadgeProps) {
  return (
    <span className={`status-badge status-badge--${tone}`}>
      <span className="status-badge__dot" aria-hidden="true" />
      {label}
    </span>
  )
}
