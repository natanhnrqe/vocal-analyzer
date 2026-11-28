# Vocal Analyzer

> Análise vocal e aprendizado musical: da gravação de voz ao piano roll.

**Estado atual: Marco 1 em andamento — estimativa de pitch validada, segmentação
pendente.** O backend estima F0 com pYIN, calcula métricas e possui ambiente de
avaliação com referências; segmentação de notas, piano roll e fluxo HTTP de análise
ainda não existem. A interface e a API funcionam, mas **nenhuma análise é exposta via
HTTP ainda**.

## O problema

Cantar afinado exige perceber altura, duração e oitava com uma precisão que o ouvido não
oferece sozinho. Ferramentas profissionais de edição vocal são caras e pouco didáticas, e
iniciantes não conseguem distinguir desafinação de erro de oitava, atraso ou nota curta
demais.

O Vocal Analyzer propõe transformar a voz em informação visual compreensível — notas,
oitava, frequência, desvio em cents e duração — e evoluir para prática guiada e correção
vocal.

## Os três marcos

| Marco | Objetivo | Principais recursos |
| --- | --- | --- |
| **1 — Analisador vocal** | Transformar uma gravação em notas visíveis. | Microfone, importação WAV/MP3, detecção de F0, oitavas, piano roll, exportação de áudio e MIDI. |
| **2 — Treinador vocal** | Praticar músicas comparando com uma referência. | Catálogo, tonalidades, referência vocal, comparação de afinação/oitava/timing, pontuação. |
| **3 — Editor vocal** | Corrigir a afinação de gravações. | Correção automática e manual, tonalidade, intensidade, vibrato, transições, exportação. |

Detalhes em [docs/06-roadmap.md](docs/06-roadmap.md).

## Stack tecnológica

**Frontend:** React 19, TypeScript 7, Vite 8, CSS, Web Audio API, AudioWorklet, Canvas 2D.

**Backend:** Python 3.12, FastAPI, Pydantic, NumPy, SciPy, Librosa, SoundFile, pytest,
Ruff.

**Ferramentas:** pnpm (frontend), uv (backend), oxlint + Prettier (frontend), Ruff
(backend).

**Planejadas (não instaladas):** CREPE, PyTorch, Demucs, PostgreSQL, SQLAlchemy, Tauri.

Justificativas e versões em [docs/05-stack-tecnologica.md](docs/05-stack-tecnologica.md).

## Estrutura do repositório

```
vocal-analyzer/
├── frontend/
│   ├── src/
│   │   ├── components/     # Componentes visuais reutilizáveis
│   │   ├── features/       # Funcionalidades (home, futuras análises)
│   │   ├── audio/          # Web Audio API e AudioWorklet (Marco 1)
│   │   ├── services/       # Cliente HTTP da API
│   │   ├── hooks/          # Hooks reutilizáveis
│   │   ├── types/          # Contratos TypeScript
│   │   └── utils/          # Funções puras e ambiente
│   ├── public/
│   └── package.json
├── backend/
│   ├── app/
│   │   ├── api/            # Rotas e dependências HTTP
│   │   ├── core/           # Configuração e tratamento de erros
│   │   ├── schemas/        # Contratos Pydantic
│   │   ├── services/       # Casos de uso (futuro)
│   │   ├── audio_engine/   # DSP e teoria musical
│   │   └── main.py         # Fábrica da aplicação FastAPI
│   ├── tests/
│   └── pyproject.toml
├── desktop/                # Documentação do empacotamento futuro (Tauri)
├── docs/                   # Documentação técnica
├── .editorconfig
├── .gitignore
└── README.md
```

## Pré-requisitos

| Ferramenta | Versão mínima | Observação |
| --- | --- | --- |
| Node.js | 22.12 | Testado com 24.14. |
| pnpm | 12.6 | Fixado em `frontend/package.json`. |
| Python | 3.12 | Fixado em `backend/.python-version`. |
| uv | 0.10 | Gerenciador de dependências Python. |
| Git | qualquer versão recente | — |

## Instalação

```bash
# Frontend
pnpm --dir frontend install

# Backend (cria backend/.venv e instala o lockfile)
cd backend
uv sync
```

## Como executar

Abra dois terminais.

**Backend** (porta 8000):

```bash
cd backend
uv run uvicorn app.main:app --reload --port 8000
```

- API: <http://localhost:8000>
- Saúde: <http://localhost:8000/health>
- Swagger UI: <http://localhost:8000/docs>

**Frontend** (porta 5173):

```bash
cd frontend
pnpm dev
```

Acesse <http://localhost:5173>. A página inicial consulta `/health` e mostra se a API está
online.

## Testes e qualidade

**Frontend:**

```bash
cd frontend
pnpm lint
pnpm typecheck
pnpm format:check
pnpm build
```

**Backend:**

```bash
cd backend
uv run pytest
uv run ruff check .
uv run ruff format --check .
```

## Configuração

| Onde | Variável | Padrão |
| --- | --- | --- |
| Frontend | `VITE_API_BASE_URL` | `http://localhost:8000` |
| Backend | `VA_ENVIRONMENT` | `development` |
| Backend | `VA_CORS_ORIGINS` | `["http://localhost:5173","http://127.0.0.1:5173"]` |

Copie os arquivos `.env.example` de cada camada para `.env`/`.env.local` quando precisar
alterar algo. Os padrões funcionam sem nenhum arquivo.

## Documentação

| Documento | Conteúdo |
| --- | --- |
| [01 — Visão geral](docs/01-visao-geral.md) | Problema, proposta de valor, público e marcos. |
| [02 — Requisitos funcionais](docs/02-requisitos-funcionais.md) | RF-01 a RF-38 por marco. |
| [03 — Requisitos não funcionais](docs/03-requisitos-nao-funcionais.md) | Desempenho, precisão, segurança, privacidade e qualidade. |
| [04 — Arquitetura](docs/04-arquitetura.md) | Camadas, fluxos e contratos. |
| [05 — Stack tecnológica](docs/05-stack-tecnologica.md) | Versões, justificativas e tecnologias planejadas. |
| [06 — Roadmap](docs/06-roadmap.md) | Tarefas, critérios de conclusão e riscos. |
| [07 — Modelo de dados](docs/07-modelo-de-dados.md) | Entidades propostas (não implementadas). |
| [08 — Processamento de áudio](docs/08-processamento-de-audio.md) | F0, notas, oitavas, YIN/pYIN/CREPE e pipeline. |
| [09 — Decisões arquiteturais](docs/09-decisoes-arquiteturais.md) | ADR-001 a ADR-010. |
| [10 — Avaliação do estimador pYIN](docs/10-avaliacao-pitch.md) | Procedimento e resultados de pitch. |

## O que já existe

- Monorepositório com frontend, backend, docs e pasta do desktop.
- Frontend React/TypeScript/Vite com página inicial e verificação da API.
- Cliente HTTP tipado, com timeout e contrato de erro.
- API FastAPI com `GET /` e `GET /health`.
- CORS restrito às origens locais do frontend.
- Contrato de erro padronizado.
- Conversão pura frequência ↔ MIDI ↔ nota, com testes.
- Contratos de domínio `PitchFrame`, `NoteEvent` e `AnalysisResult`, com schemas Pydantic
  correspondentes.
- Estimador de F0 com `librosa.pyin`, incluindo downmix de estéreo e frames sem pitch.
- Métricas de erro em Hz/cents, taxa de vozeamento e erro de oitava.
- Ambiente reproduzível de avaliação de pitch (`backend/evaluation/`), com fixtures
  sintéticas e checagem qualitativa em fala real.
- Testes com sinais sintéticos (110–880 Hz, silêncio, ruído, estéreo e transições).
- Testes automatizados do backend e validações do frontend.
- Documentação técnica completa.

## O que ainda não existe

- Captura de microfone, gravação e reprodução.
- Importação de arquivos de áudio e endpoint de análise.
- Segmentação de notas, suavização temporal e mitigação de erro de oitava.
- Piano roll.
- Exportação de áudio e MIDI.
- Banco de dados, usuários e persistência.
- Catálogo de músicas, comparação e pontuação.
- Correção vocal e separação de fontes.
- Aplicativo desktop.

## Licença

A licença ainda não foi definida pelo proprietário do projeto. Por isso, não há arquivo
`LICENSE` neste repositório. A definição da licença é uma pendência antes de qualquer
distribuição pública.
