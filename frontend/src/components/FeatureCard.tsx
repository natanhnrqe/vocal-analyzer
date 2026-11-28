import './FeatureCard.css'

interface FeatureCardProps {
  step: string
  title: string
  description: string
  status: string
}

export function FeatureCard({ step, title, description, status }: FeatureCardProps) {
  return (
    <article className="feature-card">
      <span className="feature-card__step">{step}</span>
      <h3 className="feature-card__title">{title}</h3>
      <p className="feature-card__description">{description}</p>
      <span className="feature-card__status">{status}</span>
    </article>
  )
}
