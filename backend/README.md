# Vocal Analyzer — Backend

API HTTP e futuro motor de análise vocal do projeto.

## Requisitos

- Python 3.12 (gerenciado pelo `uv`)
- [uv](https://docs.astral.sh/uv/)

## Instalação

```bash
cd backend
uv sync
```

O `uv` cria o ambiente virtual em `backend/.venv` e instala as dependências
declaradas em `pyproject.toml`, respeitando o `uv.lock`.

## Execução

```bash
cd backend
uv run uvicorn app.main:app --reload --port 8000
```

- API: <http://localhost:8000>
- Saúde: <http://localhost:8000/health>
- Swagger UI: <http://localhost:8000/docs>

## Testes e lint

```bash
uv run pytest
uv run ruff check .
uv run ruff format --check .
```

## Configuração

As variáveis de ambiente usam o prefixo `VA_` e podem ser definidas em
`backend/.env` (veja `.env.example`).

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `VA_APP_NAME` | `Vocal Analyzer API` | Nome exibido nos metadados da API. |
| `VA_APP_VERSION` | `0.1.0` | Versão informada pelo endpoint de saúde. |
| `VA_ENVIRONMENT` | `development` | Ambiente de execução. |
| `VA_CORS_ORIGINS` | `["http://localhost:5173","http://127.0.0.1:5173"]` | Origens permitidas (lista JSON). |
| `VA_DATABASE_PATH` | `data/vocal_analyzer.sqlite3` | Banco SQLite da biblioteca. |
| `VA_REFERENCE_AUDIO_DIR` | `data/reference_audio` | Diretório gerenciado dos áudios. |
| `VA_REFERENCE_MAX_AUDIO_BYTES` | `67108864` | Tamanho máximo do upload (64 MiB). |
| `VA_REFERENCE_MAX_DURATION_SECONDS` | `600` | Duração máxima do áudio. |
| `VA_REFERENCE_COMPARISON_MAX_DURATION_SECONDS` | `120` | Duração máxima da execução comparada. |

## Estrutura

```
backend/
├── app/
│   ├── api/            # Rotas HTTP e agregador de routers
│   ├── core/           # Configuração, erros e infraestrutura transversal
│   ├── reference/      # Domínio da biblioteca e armazenamento de áudio
│   ├── persistence/    # SQLite, migrações e repositório
│   ├── schemas/        # Contratos Pydantic de entrada/saída
│   ├── services/       # Análise, biblioteca e preparo de uploads
│   ├── audio_engine/   # DSP e teoria musical, sem dependência de HTTP
│   └── main.py         # Fábrica da aplicação FastAPI
├── evaluation/         # Avaliação de pitch (CLI, manifesto, fixtures)
└── tests/              # Testes automatizados com pytest
```

O diretório `backend/data/` (banco e áudios da biblioteca) é criado no primeiro uso e não
entra no controle de versão.

## Análise de pitch via HTTP

`GET /analysis/pitch/config` publica os padrões de `PitchConfig`, as opções de
`fmax_hz` e os limites de entrada do laboratório.

`POST /analysis/pitch` recebe WAV, MP3, FLAC, OGG ou M4A/AAC mono ou estéreo. O
formato é identificado pelo conteúdo, não pela extensão ou pelo `Content-Type`.
Os parâmetros opcionais na URL são `fmin_hz` (padrão 65) e `fmax_hz` (1000 por
padrão ou 1200). O limite de entrada é 16 MiB e 30 segundos.

```powershell
curl.exe --fail-with-body -H "Content-Type: audio/mpeg" --data-binary "@voz.mp3" "http://localhost:8000/analysis/pitch?fmax_hz=1200"
```

A rota encaminha o áudio ao serviço, que o decodifica em memória, valida canais e
duração, reamostra para 22.050 Hz e chama o pYIN. M4A/AAC usam o FFmpeg fornecido
pelo pacote `imageio-ffmpeg`; WAV, FLAC, OGG e MP3 usam o SoundFile/libsndfile.
Consulte [docs/11-importacao-de-audio.md](../docs/11-importacao-de-audio.md) para
formatos, limites e limitações.
A resposta usa `AnalysisResultModel` e inclui metadados, frames de pitch, notas
segmentadas, parâmetros efetivos e avisos. Frames sem vozeamento têm `voiced: false` e
`frequency_hz: null`. As falhas usam o contrato de erro da API.

## Exportação MIDI

`POST /analysis/midi` recebe as notas de uma análise já realizada, sem reenviar o áudio,
e devolve um arquivo MIDI tipo 0 (`audio/midi`) para download.

```powershell
curl.exe --fail-with-body -H "Content-Type: application/json" --data-binary "@notas.json" "http://localhost:8000/analysis/midi" --output voz.mid
```

O corpo usa os campos de `NoteEventModel`:

```json
{
  "notes": [
    {
      "start_seconds": 0.0,
      "end_seconds": 0.5,
      "frequency_hz": 261.63,
      "midi": 60,
      "name": "C",
      "octave": 4,
      "cents": 0.0,
      "confidence": 0.8,
      "pitch_curve_hz": null
    }
  ],
  "filename": "voz.mp3"
}
```

O arquivo é gerado em memória com `mido`, em 480 ticks por batida e 120 BPM (960 ticks por
segundo, ≈1,04 ms de resolução). Não há quantização, correção de pitch, escolha de escala
ou tonalidade. O nome do `.mid` deriva de `filename`, é reduzido a ASCII seguro e usa
`vocal-analyzer.mid` como fallback. Erros de validação usam `validation_error`; falhas do
exportador usam `invalid_midi_export`. Consulte
[docs/12-exportacao-midi.md](../docs/12-exportacao-midi.md).

## Biblioteca de referências

`GET /references` lista as músicas; `POST /references` cria uma referência com
`multipart/form-data` (`title` obrigatório, `artist`, `bpm`, `key_signature`,
`time_signature` opcionais e `audio`). `GET/PATCH/DELETE /references/{id}` consultam,
editam metadados e excluem (com o áudio associado). `GET /references/{id}/notes` devolve a
sequência esperada quando existir; `GET/PUT /references/{id}/status` consultam e alteram
o estado de processamento.

As notas podem ser definidas por `POST /references/{id}/notes/midi` (multipart `midi`,
limite de 2 MiB) ou extraídas do áudio com `POST /references/{id}/notes/extract`, que usa
o mesmo pYIN/segmentação do laboratório. `PATCH/DELETE /references/{id}/notes/{note_id}`
editam ou removem uma nota e `POST /references/{id}/notes/review` marca a sequência como
revisada. `GET /references/{id}/audio` serve o arquivo original com suporte a `Range`.

`POST /references/{id}/compare` recebe a execução do usuário em `multipart/form-data`
(campo `audio`, até 120 s) e os parâmetros opcionais `voice` e `start_seconds`. O serviço
reutiliza o pYIN + segmentação, alinha o trecho por um deslocamento global e devolve as
notas alinhadas, os vereditos por nota (`correct`, `sharp`, `flat`, `octave`, `wrong_note`,
`missed`, `extra`), a pontuação (afinação 60%, tempo 20%, duração 20%) e as tolerâncias
usadas. A comparação é síncrona e **não persiste** a execução nem a pontuação.

O formato do áudio é detectado pelo conteúdo (WAV, MP3, FLAC, OGG, M4A/AAC), com limite
padrão de 64 MiB e 600 s. O binário fica em `data/reference_audio/<id>/audio.<formato>`;
o SQLite guarda apenas metadados, checksum SHA-256 e a chave interna. A extração de
melodia é síncrona e pode demorar em músicas longas. Detalhes em
[docs/16-biblioteca-de-referencias.md](../docs/16-biblioteca-de-referencias.md).

## Avaliação de pitch

Para medir o estimador contra referências conhecidas (fixtures sintéticas, fala real ou
gravações próprias), veja `evaluation/README.md` e
`../docs/10-avaliacao-pitch.md`. Os áudios avaliados não são versionados.
