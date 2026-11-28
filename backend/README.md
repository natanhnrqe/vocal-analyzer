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
│   ├── services/       # Casos de uso (ainda vazio por design)
│   ├── audio_engine/   # DSP e teoria musical, sem dependência de HTTP
│   └── main.py         # Fábrica da aplicação FastAPI
├── evaluation/         # Avaliação de pitch (CLI, manifesto, fixtures)
└── tests/              # Testes automatizados com pytest
```

## Avaliação de pitch

Para medir o estimador contra referências conhecidas (fixtures sintéticas, fala real ou
gravações próprias), veja `evaluation/README.md` e
`../docs/10-avaliacao-pitch.md`. Os áudios avaliados não são versionados.
