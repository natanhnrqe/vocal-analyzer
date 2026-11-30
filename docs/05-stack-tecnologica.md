# 05 — Stack tecnológica

## 1. Critérios de escolha

1. **Adequação ao problema** — áudio e música exigem ecossistema maduro de DSP.
2. **Estabilidade** — versões compatíveis entre si e com suporte ativo.
3. **Leveza inicial** — nada de instalar IA, banco ou desktop antes da necessidade.
4. **Testabilidade** — ferramentas que permitem validar cada camada isoladamente.
5. **Continuidade** — tecnologias com comunidade ampla e documentação sólida.

## 2. Dependências instaladas — Frontend

| Tecnologia | Versão | Papel |
| --- | --- | --- |
| Node.js | 24.14.0 | Runtime de desenvolvimento (pré-requisito). |
| pnpm | 12.6.0 | Gerenciador de pacotes. |
| React | 19.3.1 | Biblioteca de UI. |
| React DOM | 19.3.1 | Renderização no DOM. |
| TypeScript | 7.0.2 | Tipagem estática. |
| Vite | 8.4.0 | Dev server e build. |
| `@vitejs/plugin-react` | 6.3.0 | Fast Refresh e transformação JSX. |
| oxlint | 1.95.0 | Lint rápido com regras de React/TypeScript. |
| Prettier | 3.10.1 | Formatação de código. |
| `@types/node` | 26.6.11 | Tipos para configuração do Vite. |
| `@types/react` / `@types/react-dom` | 19.3.3 / 19.3.0 | Tipos do React. |

### Por que React + TypeScript + Vite

- **React** tem ecossistema amplo, modelo mental simples para UI reativa e integração
  madura com Canvas e Web Audio.
- **TypeScript** torna contratos de áudio e de API explícitos, reduzindo erros em
  estruturas como eventos de nota e buffers.
- **Vite** oferece dev server rápido, build moderno e configuração mínima, sem acoplar o
  projeto a um framework pesado.
- **Canvas 2D** (nativo, sem dependência) é suficiente para o piano roll e evita uma
  biblioteca gráfica pesada.

### Por que pnpm

- Instalação mais rápida e armazenamento eficiente por hard links.
- Lockfile determinístico (`pnpm-lock.yaml`).
- Bom suporte a monorepositório caso o projeto ganhe um workspace.
- Campo `packageManager` fixa a versão usada pelo time.

## 3. Dependências instaladas — Backend

| Tecnologia | Versão | Papel |
| --- | --- | --- |
| Python | 3.12.13 | Runtime (fixado em `.python-version`). |
| uv | 0.10.9 | Gerenciador de dependências e ambientes. |
| FastAPI | 0.165.0 | Framework HTTP e OpenAPI. |
| Uvicorn | 0.54.0 | Servidor ASGI. |
| Starlette | 1.10.0 | Base ASGI usada pelo FastAPI. |
| Pydantic | 2.14.4 | Validação e serialização. |
| pydantic-settings | 2.16.3 | Configuração por ambiente. |
| python-multipart | 0.0.34 | Suporte a upload multipart (preparação). |
| NumPy | 2.5.5 | Operações numéricas e arrays de áudio. |
| SciPy | 1.18.1 | Filtros e processamento de sinais. |
| Librosa | 0.11.0 | Análise musical, STFT, pitch e features. |
| SoundFile | 0.13.1 | Leitura/escrita de WAV, FLAC, OGG e MP3 via libsndfile 1.2.2. |
| imageio-ffmpeg | 0.8.2 | Binário do FFmpeg para M4A/AAC e fallback de MP3/OGG. |
| mido | 1.3.3 | Geração e leitura de arquivos MIDI padrão. |
| pytest | 8.4.2 | Testes automatizados. |
| httpx2 | 2.16.2 | Cliente HTTP usado pelo `TestClient` do Starlette. |
| Ruff | 0.17.6 | Lint e formatação Python. |

> O `httpx2` substitui o `httpx` como dependência de teste porque o Starlette 1.10 passou
> a preferi-lo; o `TestClient` funciona sem avisos de depreciação.

### Por que Python + FastAPI

- O ecossistema de análise musical e DSP é mais maduro em Python (Librosa, SciPy,
  SoundFile, CREPE, Demucs).
- FastAPI oferece tipagem, validação automática, OpenAPI e desempenho adequado para uma
  API de análise.
- Pydantic garante contratos explícitos e mensagens de erro consistentes.
- Uvicorn é leve e suficiente para o desenvolvimento e para a primeira implantação.

### Por que Librosa + NumPy + SciPy + SoundFile

- **Librosa** fornece STFT, mel, onset detection, `pyin` e utilitários musicais.
- **NumPy** é a base de arrays e operações vetorizadas.
- **SciPy** complementa com filtros, interpolação e processamento de sinais.
- **SoundFile** lê e escreve áudio com precisão, sem depender de ffmpeg para WAV, FLAC,
  OGG e MP3.
- **imageio-ffmpeg** fornece um binário portátil do FFmpeg para M4A/AAC e para os casos
  em que o libsndfile não decodifica um codec OGG/MP3. A conversão continua em memória e
  não exige um FFmpeg global no `PATH`.

## 4. Tecnologias planejadas (não instaladas)

| Tecnologia | Marco | Motivo para adiar | Critério para instalar |
| --- | --- | --- | --- |
| CREPE / torchcrepe | 1–2 | Modelo neural pesado; exige PyTorch e validação comparativa. | Quando YIN/pYIN não atingirem a meta de precisão. |
| PyTorch | 1–3 | Dependência grande (CPU/GPU) e impacto no ambiente. | Junto com CREPE ou Demucs. |
| Demucs | 2 | Separação de fontes é custosa e não bloqueia a primeira versão. | Quando o catálogo exigir isolamento automático de vocais. |
| PostgreSQL | 2–3 | Não há persistência na fase atual. | Quando projetos/usuários precisarem sobreviver a reinícios. |
| SQLAlchemy | 2–3 | Só faz sentido com banco definido. | Junto com PostgreSQL. |
| Alembic | 2–3 | Migrações só após o primeiro schema. | Junto com SQLAlchemy. |
| Tauri | 3+ | Empacotamento desktop não é necessário para validar o produto. | Quando o fluxo web estiver estável. |
| WebSocket / SSE | 1–2 | O acompanhamento em tempo real pode começar local. | Se a análise em tempo real migrar para o servidor. |

## 5. Tecnologias opcionais / a avaliar

| Tecnologia | Uso potencial | Observação |
| --- | --- | --- |
| `torchcrepe` | Pitch neural integrado ao PyTorch. | Alternativa mais leve que o CREPE original. |
| `aubio` | Onset detection e pitch clássico. | Comparar com Librosa; instalação nativa pode ser trabalhosa. |
| `basic-pitch` | Transcrição de áudio em MIDI (Spotify). | Útil como referência, mas focado em polifonia/instrumentos. |
| `mir_eval` | Métricas de transcrição musical. | Candidato para avaliação objetiva. |
| Essentia | Análise musical abrangente. | Dependência nativa pesada; avaliar apenas se necessário. |
| `wavesurfer.js` | Visualização de forma de onda. | Pode ser substituído por Canvas próprio para manter controle. |
| Zustand / Redux | Estado global. | Não necessário enquanto o estado for local às features. |

## 6. Decisões de não instalar (fase 0)

- Nenhuma biblioteca de componentes visuais: o design é próprio e leve.
- Nenhuma biblioteca de gráficos: o piano roll será Canvas 2D.
- Nenhum ORM ou driver de banco: não há persistência.
- Nenhum framework de estado global: complexidade sem necessidade.
- Nenhuma dependência de IA: o ambiente precisa ser leve e reproduzível.

## 7. Compatibilidade e riscos de dependências

| Risco | Impacto | Mitigação |
| --- | --- | --- |
| Librosa/Numba presos a versões específicas de NumPy/Python | Falha de instalação em atualizações. | Python fixado em 3.12; `uv.lock` versionado; CI com a mesma versão. |
| MP3 sem decodificador no backend | Importação só funciona no navegador. | Decodificar no cliente e enviar WAV, ou adicionar decodificador no Marco 1. |
| `soundfile` depende de libsndfile | Pode exigir binário no Windows/Linux. | O wheel oficial já inclui a biblioteca; validar em CI. |
| Modelos neurais exigem GPU/CPU intensiva | Latência e custo. | Manter algoritmos clássicos como padrão; IA como opção. |
| Atualizações major de React/Vite | Quebra de build. | Dependências com faixa de versão e lockfile; atualizar de forma planejada. |

## 8. Ferramentas de qualidade

| Ferramenta | Escopo | Comando |
| --- | --- | --- |
| TypeScript | Frontend | `pnpm typecheck` |
| oxlint | Frontend | `pnpm lint` |
| Prettier | Frontend | `pnpm format` / `pnpm format:check` |
| Ruff (lint) | Backend | `uv run ruff check .` |
| Ruff (format) | Backend | `uv run ruff format --check .` |
| pytest | Backend | `uv run pytest` |

Não há pipeline de CI configurado nesta fase; os mesmos comandos devem ser usados no
CI quando ele for criado.
