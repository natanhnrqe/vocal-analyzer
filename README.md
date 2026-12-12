# Vocal Analyzer

> Análise vocal e aprendizado musical: da gravação de voz ao piano roll.

A **Biblioteca** permite analisar uma música, selecionar notas e inspecionar a curva da
voz de referência. O botão **Cantar junto** adiciona o traço do microfone ao mesmo editor.
O **Laboratório** grava e analisa áudio com pYIN e exporta o áudio original
e as notas em MIDI. As referências são armazenadas localmente.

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

**Backend:** Python 3.12, FastAPI, Pydantic, NumPy, SciPy, Librosa, SoundFile, SQLite,
pytest, Ruff.

**Ferramentas:** pnpm (frontend), uv (backend), oxlint + Prettier (frontend), Ruff
(backend).

**Opcional para a voz guia:** Demucs com PyTorch e TorchAudio em um ambiente separado.

**Planejadas:** CREPE, PostgreSQL, SQLAlchemy, Tauri.

Justificativas e versões em [docs/05-stack-tecnologica.md](docs/05-stack-tecnologica.md).

## Estrutura do repositório

```
vocal-analyzer/
├── frontend/
│   ├── src/
│   │   ├── components/     # Componentes visuais reutilizáveis
│   │   ├── features/       # Laboratório vocal e interface inicial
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
│   │   ├── reference/      # Domínio e armazenamento da biblioteca
│   │   ├── persistence/    # SQLite, migrações e repositório
│   │   ├── schemas/        # Contratos Pydantic
│   │   ├── services/       # Casos de uso (análise e biblioteca)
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

Acesse <http://localhost:5173> para abrir a **Biblioteca**. Importe ou selecione uma música
e use **Analisar voz**. Se já houver notas, a ação padrão gera somente o contorno vocal.
Selecione uma nota para inspecionar frequência e cents ou ouvir um trecho em repetição.
Clique na régua ou numa área vazia da grade para posicionar a reprodução. Um clique na nota
mantém a função de seleção. Arraste a janela na visão geral para mudar o trecho visível ou
use **Música inteira** para alcançar qualquer instante na régua. O arraste do cursor mostra
uma prévia do tempo. Se o áudio estava tocando, ele pausa durante o gesto e retoma no ponto
escolhido ao soltar. **Esc** cancela o arraste.

Na Biblioteca, clique em **Cantar junto** para ativar o microfone e em **Reproduzir** para
praticar. Use fones para evitar que o acompanhamento entre no microfone. **Encerrar canto**
desativa a captura. Se a sua extensão estiver fora da região visível, **Enquadrar vozes**
ajusta a altura da grade quando você escolher.

Pausar interrompe o envio de amostras ao detector e mantém o microfone pronto para retomar.
Retomadas, buscas e repetições abrem trechos separados da voz. Ao voltar no tempo e cantar
novamente, as duas passagens continuam visíveis. A leitura prioriza a passagem mais recente
no ponto consultado. Pausar, parar ou encerrar o canto preserva a curva em memória enquanto
a referência estiver aberta. Use **Limpar sua voz** para descartá-la.

### Relógio e latência

A reprodução e o microfone usam o mesmo `AudioContext`. O Worklet marca o início da captura
pela posição da amostra no contexto. O Worker devolve os tempos dos centros das janelas de
análise. A Biblioteca converte esses tempos para a posição da música usando o início agendado
da fonte e o trecho selecionado. O momento em que o Worker entrega a estimativa não entra
no cálculo da posição.

O playhead estima a posição audível pelo par de relógios de `getOutputTimestamp()`. Quando
esse par está indisponível, usa o relógio do contexto com as latências de saída informadas
pelo navegador. A posição da voz desconta a estimativa de saída e a latência de entrada
reportada pelo microfone, quando disponível. **Ajustes do microfone** permite compensação
adicional. A precisão depende do navegador e do dispositivo. Para medir o erro físico,
use um retorno de áudio controlado com pulsos conhecidos.

Para preparar a guia, use uma faixa que já contenha só voz, envie uma faixa vocal isolada
da mesma versão e duração do acompanhamento ou use a separação com Demucs. Os detalhes
da referência incluem edição de metadados, importação de MIDI e revisão de notas.
O áudio fica em `backend/data/reference_audio/` e os metadados em
`backend/data/vocal_analyzer.sqlite3`.

### Separação automática de vocais

Instale o Demucs 4 em um ambiente Python separado, com versões compatíveis de PyTorch
e TorchAudio. Por exemplo, em um ambiente Python 3.12 para CPU:

```bash
python -m pip install torch==2.5.1 torchaudio==2.5.1 --index-url https://download.pytorch.org/whl/cpu
python -m pip install demucs==4.0.1 soundfile
```

Defina `VA_REFERENCE_DEMUCS_PYTHON` no `.env` do backend com o caminho absoluto do
executável Python desse ambiente e reinicie o servidor. Na primeira separação o Demucs
baixa o modelo `htdemucs`. O estúdio continua reproduzindo o áudio importado enquanto
usa a voz isolada para extrair o contorno e as notas guia.

## Testes e qualidade

**Frontend:**

```bash
cd frontend
pnpm test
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
| Backend | `VA_DATABASE_PATH` | `data/vocal_analyzer.sqlite3` |
| Backend | `VA_REFERENCE_AUDIO_DIR` | `data/reference_audio` |
| Backend | `VA_REFERENCE_MAX_AUDIO_BYTES` | `67108864` (64 MiB) |
| Backend | `VA_REFERENCE_MAX_DURATION_SECONDS` | `600` |
| Backend | `VA_REFERENCE_DEMUCS_PYTHON` | Opcional, caminho para o Python com Demucs |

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
| [07 — Modelo de dados](docs/07-modelo-de-dados.md) | Modelo implementado da biblioteca e entidades propostas. |
| [08 — Processamento de áudio](docs/08-processamento-de-audio.md) | F0, notas, oitavas, YIN/pYIN/CREPE e pipeline. |
| [09 — Decisões arquiteturais](docs/09-decisoes-arquiteturais.md) | ADR-001 a ADR-012. |
| [10 — Avaliação do estimador pYIN](docs/10-avaliacao-pitch.md) | Procedimento e resultados de pitch. |
| [12 — Exportação MIDI](docs/12-exportacao-midi.md) | Conversão de notas, API, ticks e limitações. |
| [13 — Exportação do áudio original](docs/13-exportacao-de-audio.md) | Download sem conversão, formato e garantias. |
| [14 — Benchmark Python de F0](docs/14-benchmark-python-pitch.md) | aubio, Praat, pYIN e YIN do frontend na mesma suite e numa gravação real de canto; licenças e arquitetura. |
| [16 — Biblioteca de referências](docs/16-biblioteca-de-referencias.md) | Modelo, SQLite, áudio, API, MIDI, extração e interface dos Marcos 2.1–2.3. |

## O que já existe

- Monorepositório com frontend, backend, docs e pasta do desktop.
- Laboratório React/TypeScript/Vite com captura PCM, importação e reprodução de áudio.
- Cliente HTTP tipado, com timeout e contrato de erro.
- API FastAPI com `GET /`, `GET /health`, `GET /analysis/pitch/config`,
  `POST /analysis/pitch` e `POST /analysis/midi`.
- CORS restrito às origens locais do frontend.
- Contrato de erro padronizado.
- Conversão pura frequência ↔ MIDI ↔ nota, com testes.
- Contratos de domínio `PitchFrame`, `NoteEvent` e `AnalysisResult`, com schemas Pydantic
  correspondentes.
- Estimador de F0 com `librosa.pyin`, incluindo downmix de estéreo e frames sem pitch.
- Segmentação pura de notas (`AnalysisResult.notes`) com parâmetros configuráveis,
  preservação do contorno e testes sintéticos.
- Monitor ao vivo com piano roll em Canvas, notas provisórias e retenção de pitch.
- Download do áudio original, preservando bytes, nome, formato, taxa e canais.
- Exportação MIDI das notas segmentadas, sem quantização e sem reenviar o áudio.
- Métricas de erro em Hz/cents, taxa de vozeamento e erro de oitava.
- Ambiente reproduzível de avaliação de pitch (`backend/evaluation/`), com fixtures
  sintéticas e checagem qualitativa em fala real.
- Testes com sinais sintéticos (110–880 Hz, silêncio, ruído, estéreo e transições).
- Biblioteca local de músicas de referência com SQLite, migrações e áudio em diretório
  gerenciado.
- API de referências (`/references`): criar, listar, consultar, editar metadados,
  consultar estado/notas, excluir, reproduzir o áudio, importar MIDI e extrair melodia.
- Edição, remoção e revisão de notas esperadas antes do treino.
- **Biblioteca** (`#library`) para editar e inspecionar a voz de referência e cantar junto
  com o microfone sobre a mesma grade durante a reprodução.
- Testes automatizados do backend e validações do frontend.
- Documentação técnica completa.

## O que ainda não existe

- Mitigação de erro de oitava e correção de pitch.
- Usuários, autenticação e sincronização entre dispositivos.
- Pontuação e treinamento completo.
- Correção vocal.
- Aplicativo desktop.

## Licença

A licença ainda não foi definida pelo proprietário do projeto. Por isso, não há arquivo
`LICENSE` neste repositório. A definição da licença é uma pendência antes de qualquer
distribuição pública.
