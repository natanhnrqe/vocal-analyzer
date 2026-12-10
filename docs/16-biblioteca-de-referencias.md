# 16 — Biblioteca de músicas de referência

> **Marco 2.1 — concluído.** Esta etapa cria o modelo, a persistência, o armazenamento
> de áudio, a API e a interface da biblioteca. Ela **não** extrai melodia, não reproduz
> sincronizado e não compara a voz do usuário; isso pertence aos marcos seguintes.

## 1. Objetivo e escopo

O treinador vocal precisa de um acervo local de músicas de referência. Cada referência
combina:

- um áudio original (a música ou uma faixa vocal);
- metadados musicais editáveis (título, artista, BPM, tonalidade e compasso);
- uma sequência de notas esperadas, opcional nesta etapa;
- um estado explícito de processamento e a origem dos dados.

O Marco 2.1 entrega a **biblioteca**: importar, listar, consultar, editar metadados,
consultar o estado e excluir. As notas já têm modelo e persistência prontos para a
importação de MIDI (2.2) e a extração automática (2.3), mas nenhum endpoint as gera.

### Fora do escopo

- Reprodução sincronizada com a captura.
- Separação de voz (Demucs) e remoção de vocais.
- Extração de melodia, importação de MIDI e edição avançada de notas.
- Comparação, alinhamento, pontuação e treinamento.
- Autenticação, multiusuário e servidor remoto.

## 2. Arquitetura

A biblioteca segue a mesma separação do restante do backend: domínio puro, persistência e
armazenamento independentes, casos de uso no serviço e Pydantic apenas na borda HTTP.

```mermaid
flowchart LR
    UI["React<br/>features/library"] -->|HTTP| API["FastAPI<br/>api/routes/references.py"]
    API --> SCHEMA["schemas/reference.py<br/>Pydantic"]
    API --> SVC["services/reference_library.py"]
    SVC --> DOMAIN["reference/models.py<br/>dataclasses puras"]
    SVC --> REPO["persistence/reference_repository.py"]
    SVC --> STORE["reference/storage.py"]
    REPO --> DB[("SQLite<br/>data/vocal_analyzer.sqlite3")]
    STORE --> FS[("data/reference_audio/<id>/audio.<fmt>")]
```

| Pacote | Responsabilidade | Depende de |
| --- | --- | --- |
| `app/reference/` | Modelos, erros e armazenamento de áudio. | `audio_engine`, stdlib |
| `app/persistence/` | Conexão SQLite, migrações e repositório. | `reference`, stdlib |
| `app/services/reference_library.py` | Casos de uso e consistência banco/arquivo. | domínio, persistência, storage |
| `app/schemas/reference.py` | Contratos HTTP (`from_domain`). | Pydantic |
| `app/api/routes/references.py` | Endpoints, upload e tradução de erros. | FastAPI, serviço |

Regras mantidas:

- O domínio não importa FastAPI, Pydantic, SQLite nem o filesystem.
- O repositório não conhece HTTP; o serviço não conhece FastAPI.
- O `schemas` não contém regra de negócio: apenas converte e valida a forma do JSON/form.
- Nada é inicializado em disco no import do módulo: banco e diretório são preparados no
  primeiro uso, o que mantém testes e CLI livres de efeitos colaterais.

## 3. Modelo de domínio

Arquivo: `backend/app/reference/models.py`. Todas as classes são `dataclass(frozen=True,
slots=True)` e validam invariantes no construtor, levantando `ReferenceValidationError`.

### 3.1 `ReferenceTrack`

| Campo | Tipo | Regra |
| --- | --- | --- |
| `id` | `str` | UUID v4 estável, gerado na criação. |
| `title` | `str` | Obrigatório, 1–200 caracteres após `strip`. |
| `artist` | `str?` | Até 200 caracteres; vazio vira `None`. |
| `bpm` | `float?` | `0 < bpm <= 400`; finito. |
| `key_signature` | `str?` | Até 32 caracteres. |
| `time_signature` | `str?` | Até 16 caracteres. |
| `audio` | `ReferenceAudio` | Obrigatório. |
| `note_sequence` | `ReferenceNoteSequence?` | `None` até haver notas. |
| `processing_status` | `ProcessingStatus` | Padrão `pending`. |
| `data_source` | `DataSource` | Padrão `manual`. |
| `schema_version` | `int` | Inicia em 1; permite evolução. |
| `created_at` / `updated_at` | `datetime` | UTC, com fuso; `updated_at >= created_at`. |

Propriedades derivadas: `duration_seconds` (do áudio) e `has_notes`.

### 3.2 `ReferenceAudio`

Representa o arquivo associado, **sem** guardar o binário no banco.

| Campo | Regra |
| --- | --- |
| `original_name` | Nome de exibição, até 255 caracteres; sem diretórios nem controle. |
| `format` | Detectado pelo conteúdo e normalizado em maiúsculas (`WAV`, `MP3`, `M4A`...). |
| `size_bytes` | Inteiro positivo. |
| `duration_seconds` | Finito e positivo. |
| `sample_rate_hz` | Inteiro positivo. |
| `channels` | 1 (mono) ou 2 (estéreo). |
| `storage_key` | Caminho relativo seguro no padrão POSIX (`<id>/audio.<fmt>`). |
| `checksum_sha256` | SHA-256 hexadecimal do conteúdo gravado. |

### 3.3 `ReferenceNote`

| Campo | Regra |
| --- | --- |
| `id` | Identidade do evento (UUID por padrão). |
| `midi_note` | Inteiro 0–127. |
| `start_seconds` | Finito, `>= 0`. |
| `end_seconds` | Finito, estritamente maior que o início. |
| `confidence` | 0–1. |
| `source` | `manual`, `midi_import`, `audio_extraction` ou `external`. |
| `voice` | Inteiro `>= 0`; `0` é a melodia única. |

O intervalo é **`[start_seconds, end_seconds)`**: o fim é exclusivo. `name`, `octave`,
`frequency_hz`, `label` e `duration_seconds` são derivados de
`app/audio_engine/notes.py`, sem duplicar dados no banco.

### 3.4 `ReferenceNoteSequence`

Sequência imutável de notas com `source`, `extraction_method`, `validation_state`
(`unvalidated`, `needs_review`, `reviewed`) e `created_at`. As notas são ordenadas de
forma estável por início, voz, altura, fim e id. Regras importantes:

- **Notas repetidas são preservadas** (mesma altura em eventos distintos).
- **Sobreposição é permitida**, inclusive entre vozes, para não impedir polifonia futura.
- Uma sequência vazia tem duração 0.

### 3.5 Enums

| Enum | Valores |
| --- | --- |
| `DataSource` | `midi_import`, `audio_extraction`, `manual`, `external` |
| `ProcessingStatus` | `pending`, `processing`, `completed`, `failed`, `needs_review` |
| `ValidationState` | `unvalidated`, `needs_review`, `reviewed` |

## 4. Persistência SQLite

Arquivos: `app/persistence/database.py`, `migrations.py` e `reference_repository.py`.
Usa o módulo `sqlite3` da biblioteca padrão, sem ORM e sem Alembic.

### 4.1 Conexão e migrações

- Conexões curtas por operação, com `sqlite3.Row`, `PRAGMA foreign_keys = ON` e
  `journal_mode = WAL`.
- A tabela `schema_migrations(version, description, applied_at)` controla o que já foi
  aplicado. Cada migração roda em transação e é registrada ao final.
- O banco é criado no primeiro uso (`ensure_initialized`), não no import.
- O caminho padrão é `backend/data/vocal_analyzer.sqlite3` (configurável).

### 4.2 Tabelas

```mermaid
erDiagram
    reference_tracks ||--o| reference_audio : "1:1"
    reference_tracks ||--o| reference_note_sequences : "1:1"
    reference_note_sequences ||--o{ reference_notes : "1:N"

    reference_tracks {
        text id PK
        text title
        text artist
        real bpm
        text key_signature
        text time_signature
        text processing_status
        text data_source
        int schema_version
        text created_at
        text updated_at
    }
    reference_audio {
        text track_id PK,FK
        text original_name
        text format
        int size_bytes
        real duration_seconds
        int sample_rate_hz
        int channels
        text storage_key UNIQUE
        text checksum_sha256
    }
    reference_note_sequences {
        text track_id PK,FK
        text source
        text extraction_method
        text validation_state
        text created_at
    }
    reference_notes {
        text id PK
        text track_id FK
        int position
        int midi_note
        real start_seconds
        real end_seconds
        real confidence
        text source
        int voice
    }
```

Integridade:

- `ON DELETE CASCADE` em áudio, sequência e notas. Excluir a referência remove tudo.
- `CHECK` reproduz as invariantes do domínio (tamanho/duração positivos, MIDI 0–127,
  `end > start`, confiança 0–1, canais 1–2).
- Índice `reference_notes(track_id, start_seconds)` para leitura ordenada.
- O repositório grava a sequência e as notas em uma única transação; `position`
  preserva a ordem.

### 4.3 Recuperação após reinício

Testes cobrem a reabertura do banco em outra instância do repositório, garantindo que
metadados, áudio e notas permanecem disponíveis. O áudio é lido do filesystem pela
`storage_key`; o banco apenas descreve o arquivo.

## 5. Armazenamento de áudio

Arquivo: `app/reference/storage.py`, implementação `LocalReferenceAudioStorage`.

- O binário fica em `data/reference_audio/` (configurável por
  `VA_REFERENCE_AUDIO_DIR`), nunca no SQLite.
- A chave é **gerada pela aplicação** a partir do UUID e do formato detectado:
  `<id>/audio.<formato>`. O nome enviado não participa do caminho.
- O nome original é sanitizado (`../`, separadores, caracteres de controle) e guardado
  só para exibição.
- A gravação é atômica: escreve um temporário e troca com `os.replace`.
- `path_for`/`delete` validam a chave contra `..`, caminho absoluto e separadores
  Windows; uma chave fora da raiz é rejeitada.
- SHA-256 do conteúdo é persistido para verificação de integridade.

### 5.1 Validação de conteúdo e limites

A importação reutiliza `app/audio_engine/audio.py`:

- `detect_audio_format` identifica o formato pelo **conteúdo**, ignorando extensão e
  `Content-Type`.
- `probe_audio` valida o arquivo sem decodificar bibliotecas inteiras: WAV/FLAC/OGG/MP3
  leem cabeçalho e um bloco curto via SoundFile; M4A/AAC usam FFmpeg em taxa reduzida.
- Limites padrão: **64 MiB** e **600 s** (`VA_REFERENCE_MAX_AUDIO_BYTES`,
  `VA_REFERENCE_MAX_DURATION_SECONDS`).
- Mono ou estéreo apenas; arquivos vazios, corrompidos ou com mais de dois canais são
  rejeitados.

### 5.2 Consistência entre banco e arquivo

- **Criação:** valida e grava o arquivo, depois persiste. Se o banco falhar, o arquivo é
  removido.
- **Exclusão:** remove o registro (com cascata no banco) e depois o arquivo. Se o arquivo
  não puder ser removido, a exclusão permanece válida e o arquivo órfão é registrado em
  log com a chave, para limpeza posterior.

## 6. API HTTP

Prefixo: `/references`. Os contratos Pydantic ficam em `app/schemas/reference.py` e
traduzem o domínio com `from_domain`.

| Método | Rota | Uso |
| --- | --- | --- |
| `GET` | `/references` | Lista as referências (mais recentes primeiro), sem notas. |
| `POST` | `/references` | Cria a partir de `multipart/form-data` (áudio + metadados). |
| `GET` | `/references/{id}` | Detalhe com áudio, metadados e `note_sequence` (ou `null`). |
| `PATCH` | `/references/{id}` | Atualiza título, artista, BPM, tonalidade e compasso. |
| `GET` | `/references/{id}/status` | Consulta o estado de processamento. |
| `PUT` | `/references/{id}/status` | Atualiza o estado de processamento. |
| `GET` | `/references/{id}/notes` | Consulta a sequência de notas esperadas. |
| `DELETE` | `/references/{id}` | Exclui a referência e o áudio associado (204). |

### 6.1 Criação

Campos de formulário: `title` (obrigatório), `artist`, `bpm`, `key_signature`,
`time_signature` (opcionais) e `audio` (arquivo). A referência nasce com
`processing_status = pending` e `data_source = manual`; **a API não extrai notas** nesta
etapa. A duração e o formato vêm do conteúdo validado.

### 6.2 Erros

O envelope de erro existente é preservado: `{"error": {"code", "message"}}`.

| Situação | HTTP | `code` |
| --- | --- | --- |
| Referência inexistente | 404 | `reference_not_found` |
| Notas ainda não definidas | 404 | `reference_notes_not_found` |
| Áudio vazio/inválido, metadados inválidos | 400 | `empty_audio`, `invalid_reference_audio`, `invalid_reference` |
| Arquivo acima do tamanho/duração | 413 | `audio_too_large`, `audio_too_long` |
| Falha de escrita/remoção do arquivo | 500 | `reference_storage_error` |
| Corpo/formato inválido | 422 | `validation_error` |

Erros de domínio são traduzidos na rota; o domínio não conhece HTTP.

### 6.3 Configuração

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `VA_DATABASE_PATH` | `data/vocal_analyzer.sqlite3` | Banco local. |
| `VA_REFERENCE_AUDIO_DIR` | `data/reference_audio` | Diretório gerenciado do áudio. |
| `VA_REFERENCE_MAX_AUDIO_BYTES` | `67108864` (64 MiB) | Tamanho máximo do upload. |
| `VA_REFERENCE_MAX_DURATION_SECONDS` | `600` | Duração máxima. |

`backend/data/` está no `.gitignore`: os dados são locais e não entram no repositório.

## 7. Frontend

Rota hash `#library`, registrada em `App.tsx`. A navegação existente ganhou o item
**Biblioteca**, no mesmo padrão visual dos modos **Laboratório** e **Ao vivo**.

```
frontend/src/
├── features/library/
│   ├── LibraryPage.tsx        # orquestra lista, detalhe e importação
│   ├── ReferenceList.tsx      # lista com estado e arquivo
│   ├── ReferenceImportForm.tsx# upload + metadados + validação local
│   ├── ReferenceDetail.tsx    # metadados, áudio, notas e exclusão
│   ├── referenceFormat.ts     # funções puras (formatação/validação)
│   └── LibraryPage.css        # identidade visual reaproveitada
├── services/api/references.ts # cliente HTTP tipado
├── types/reference.ts         # espelho dos contratos Pydantic
└── utils/errors.ts            # mensagem exibível de falhas
```

Funcionalidades:

- **Listar** a biblioteca em painel próprio, com estado de processamento, duração,
  origem e nome do arquivo.
- **Importar** áudio com título pré-preenchido a partir do nome do arquivo, artista e
  metadados opcionais; erros de validação aparecem no formulário.
- **Ver detalhes** de áudio (formato, taxa, canais, tamanho) e da sequência de notas,
  quando existir.
- **Editar** título/artista e demais metadados, refletindo a mudança na lista.
- **Excluir** com confirmação explícita, avisando que o áudio também será removido.
- Aviso claro de que a sequência de notas esperadas será definida em etapa posterior.

O cliente HTTP reutiliza `apiRequest` (base URL, timeout, `ApiError`, envelope de erro) e
envia a importação como `FormData`, sem definir `Content-Type` manualmente.

## 8. Testes

### Backend

| Arquivo | Cobertura |
| --- | --- |
| `tests/test_reference_domain.py` | Invariantes, derivação de nome/oitava/frequência, notas repetidas, polifonia, ordenação, tempos inválidos. |
| `tests/test_reference_repository.py` | CRUD, cascata, integridade referencial, reabertura do banco, substituição de sequência. |
| `tests/test_reference_storage.py` | Chave segura, gravação atômica, idempotência, remoção e limpeza após falha do banco. |
| `tests/test_reference_api.py` | Fluxo completo, listagem, edição, exclusão, áudio no diretório gerenciado, validação de conteúdo, limites, erros e notas. |

A fixture `client` usa `tmp_path` para banco e áudio, sem tocar `backend/data`.

### Frontend

`tests/referenceFormat.test.mjs` cobre formatação, rótulos, validação de título e BPM,
derivação do título e resumo de notas. `tests/referenceApi.test.mjs` cobre multipart,
JSON de atualização, listagem, consulta e exclusão com `fetch` simulado.

### Comandos

```bash
cd backend
uv run pytest -q
uv run ruff check .
uv run ruff format --check .

cd ../frontend
pnpm test
pnpm lint
pnpm typecheck
pnpm build
```

## 9. Limitações conhecidas

- Não há extração de notas nem importação de MIDI: `note_sequence` fica `null` até o
  Marco 2.2/2.3.
- Não há reprodução do áudio na interface; o arquivo é armazenado, mas ainda não é
  servido por endpoint de streaming.
- O endpoint de notas existe para consumo futuro; a edição de notas não foi implementada.
- A API é local e **sem autenticação**: qualquer cliente com acesso à porta pode ler,
  importar e excluir. Não expor publicamente.
- O SQLite é local e adequado a um único usuário/processo; não há concorrência
  multiusuário nem migração para PostgreSQL.
- O checksum é gravado, mas não há rotina automática de verificação/recuperação de
  arquivos corrompidos.
- Formatos exóticos de MP3/OGG dependem do FFmpeg empacotado; a mensagem de erro é
  genérica.
- O limite de 64 MiB/600 s é conservador para músicas longas em alta qualidade.
- O nome original é apenas exibição; não é usado para localizar o arquivo.
- Exclusão de arquivo órfão é logada, não reconciliada automaticamente.
- A interface não tem testes de DOM (o projeto não possui biblioteca de testes de
  componentes); só as funções puras e o cliente HTTP são testados.

## 10. Próximos passos (Marco 2.2/2.3)

1. **Importação de MIDI** para preencher `note_sequence` com origem `midi_import`.
2. **Extração de melodia** do áudio, com estado `processing`/`needs_review` e
   `validation_state` coerente.
3. **Reprodução** do áudio armazenado (endpoint de streaming e player no detalhe).
4. **Edição/revisão** de notas (mover, dividir, ajustar confiança) antes de usar como
   referência de treino.
5. **Alinhamento e comparação** da execução do usuário com a referência (Marco 2.4+).

O modelo já suporta notas repetidas, múltiplas vozes, origem por nota e versionamento de
schema, evitando migrações estruturais nessas etapas.

## 11. Verificação manual

1. Inicie o backend e o frontend conforme o README.
2. Abra `http://localhost:5173/#library`.
3. Importe um WAV/MP3 curto; confirme a mensagem de duração/formato e o cartão na lista.
4. Abra os detalhes, edite título e artista e confirme a atualização na lista.
5. Confira em `backend/data/reference_audio/<id>/audio.<fmt>` que o arquivo existe e que
   o nome enviado não virou caminho.
6. Reinicie o backend e recarregue a página: a referência deve continuar lá.
7. Exclua com confirmação e verifique que o cartão e o diretório do áudio sumiram.
8. Consulte `http://localhost:8000/docs` e teste os endpoints de lista, detalhe, notas e
   status.
