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

## Estrutura

```
backend/
├── app/
│   ├── api/            # Rotas HTTP e agregador de routers
│   ├── core/           # Configuração, erros e infraestrutura transversal
│   ├── schemas/        # Contratos Pydantic de entrada/saída
│   ├── services/       # Preparo dos uploads e execução do estimador
│   ├── audio_engine/   # DSP e teoria musical, sem dependência de HTTP
│   └── main.py         # Fábrica da aplicação FastAPI
├── evaluation/         # Avaliação de pitch (CLI, manifesto, fixtures)
└── tests/              # Testes automatizados com pytest
```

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

## Avaliação de pitch

Para medir o estimador contra referências conhecidas (fixtures sintéticas, fala real ou
gravações próprias), veja `evaluation/README.md` e
`../docs/10-avaliacao-pitch.md`. Os áudios avaliados não são versionados.
