import { FeatureCard } from '../../components/FeatureCard'
import { StatusBadge, type StatusTone } from '../../components/StatusBadge'
import { useBackendHealth } from '../../hooks/useBackendHealth'
import { getApiBaseUrl } from '../../utils/env'
import './HomePage.css'

const milestones = [
  {
    step: 'Marco 1',
    title: 'Analisador vocal',
    description:
      'Gravação pelo microfone, importação de WAV/MP3/FLAC/OGG/M4A, detecção de F0, identificação de notas e oitavas e piano roll.',
    status: 'Próximo',
  },
  {
    step: 'Marco 2',
    title: 'Treinador vocal',
    description:
      'Catálogo de músicas, referência vocal isolada, comparação de afinação, oitava, duração e timing com pontuação.',
    status: 'Planejado',
  },
  {
    step: 'Marco 3',
    title: 'Editor vocal',
    description:
      'Correção de pitch e duração, mudança de tonalidade, controle de vibrato e transições, exportação do áudio corrigido.',
    status: 'Planejado',
  },
]

const techTags = ['React', 'TypeScript', 'Vite', 'FastAPI', 'Librosa', 'Canvas 2D']

function formatTimestamp(value: string): string {
  const date = new Date(value)

  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('pt-BR')
}

export function HomePage() {
  const { status, data, error, refresh } = useBackendHealth()

  const tone: StatusTone =
    status === 'online' ? 'positive' : status === 'offline' ? 'negative' : 'neutral'
  const statusLabel =
    status === 'online' ? 'API online' : status === 'offline' ? 'API indisponível' : 'Verificando…'

  return (
    <div className="home">
      <header className="home__header">
        <div className="brand">
          <span className="brand__mark" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
            <i />
          </span>
          <span className="brand__name">Vocal Analyzer</span>
        </div>
        <span className="home__phase">Fundação técnica · v0.1.0</span>
      </header>

      <main className="home__main">
        <section className="hero" aria-labelledby="hero-title">
          <p className="hero__eyebrow">Análise vocal e aprendizado musical</p>
          <h1 id="hero-title" className="hero__title">
            Sua voz, visível em notas.
          </h1>
          <p className="hero__lead">
            O Vocal Analyzer transforma gravações de voz em uma representação musical no piano roll,
            com foco em precisão de pitch, oitavas corretas e evolução gradual até o treinador e o
            corretor vocal.
          </p>
          <ul className="hero__tags" aria-label="Tecnologias da base do projeto">
            {techTags.map((tag) => (
              <li key={tag}>{tag}</li>
            ))}
          </ul>
        </section>

        <section className="status-panel" aria-labelledby="status-title">
          <div className="status-panel__header">
            <div>
              <h2 id="status-title" className="status-panel__title">
                Conexão com a API
              </h2>
              <p className="status-panel__endpoint">
                <code>{getApiBaseUrl()}/health</code>
              </p>
            </div>
            <StatusBadge tone={tone} label={statusLabel} />
          </div>

          <div className="status-panel__body" aria-live="polite">
            {status === 'checking' && (
              <p className="status-panel__message">Consultando o endpoint de saúde do backend…</p>
            )}

            {status === 'online' && data && (
              <dl className="status-panel__grid">
                <div>
                  <dt>Serviço</dt>
                  <dd>{data.service}</dd>
                </div>
                <div>
                  <dt>Versão</dt>
                  <dd>{data.version}</dd>
                </div>
                <div>
                  <dt>Ambiente</dt>
                  <dd>{data.environment}</dd>
                </div>
                <div>
                  <dt>Resposta em</dt>
                  <dd>{formatTimestamp(data.timestamp)}</dd>
                </div>
              </dl>
            )}

            {status === 'offline' && (
              <div className="status-panel__message">
                <p>{error}</p>
                <p className="status-panel__hint">
                  Inicie o backend com{' '}
                  <code>cd backend &amp;&amp; uv run uvicorn app.main:app --reload</code>.
                </p>
              </div>
            )}
          </div>

          <button
            type="button"
            className="status-panel__refresh"
            onClick={refresh}
            disabled={status === 'checking'}
          >
            Verificar novamente
          </button>
        </section>

        <section className="milestones" aria-labelledby="milestones-title">
          <div className="milestones__header">
            <h2 id="milestones-title" className="milestones__title">
              Três marcos, uma fundação
            </h2>
            <p className="milestones__subtitle">
              Nesta etapa apenas a infraestrutura está pronta. As funcionalidades abaixo serão
              construídas de forma incremental.
            </p>
          </div>
          <div className="milestones__grid">
            {milestones.map((milestone) => (
              <FeatureCard key={milestone.step} {...milestone} />
            ))}
          </div>
        </section>
      </main>

      <footer className="home__footer">
        <p>Fase 0 — estruturação inicial. Nenhuma análise de áudio foi implementada ainda.</p>
        <p>
          Documentação técnica em <code>docs/</code> · Backend em <code>backend/</code> · Frontend
          em <code>frontend/</code>
        </p>
      </footer>
    </div>
  )
}
