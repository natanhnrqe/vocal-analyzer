# 16 — Biblioteca de músicas de referência

> **Marcos 2.1, 2.2 e 2.3 — concluídos.** A biblioteca importa áudio, importa MIDI,
> extrai melodia do áudio, reproduz o arquivo original e permite revisar as notas. Ela
> ainda **não** reproduz sincronizada com a captura nem compara a voz do usuário; isso
> pertence aos próximos marcos.

## 1. Objetivo e escopo

O treinador vocal precisa de um acervo local de músicas de referência. Cada referência
combina:

- um áudio original (a música ou uma faixa vocal);
- metadados musicais editáveis (título, artista, BPM, tonalidade e compasso);
- uma sequência de notas esperadas, importada de MIDI ou extraída do áudio;
- um estado explícito de processamento e a origem dos dados.

A biblioteca entrega **importar, listar, consultar, editar metadados, consultar o estado,
excluir, reproduzir o áudio, importar MIDI, extrair melodia e revisar/editar notas**.

### Fora do escopo

- Reprodução sincronizada com a captura e alinhamento temporal.
- Separação de voz (Demucs) e remoção de vocais.
- Comparação, pontuação e treinamento completo.
- Adicionar notas manualmente pela interface ou dividir uma nota em duas.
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
| `app/services/reference_library.py` | Casos de uso e consistência banco/arquivo. | domínio, persistência, storage, `audio_engine` |
| `app/audio_engine/midi_import.py` | Leitura pura de MIDI (notas, BPM, tonalidade e compasso). | `mido` |
| `app/audio_engine/pitch.py` e `segmentation.py` | Extração de F0 e segmentação usadas na melodia. | Librosa |
| `app/schemas/reference.py` | Contratos HTTP (`from_domain`). | Pydantic |
| `app/api/routes/references.py` | Endpoints, upload, streaming e tradução de erros. | FastAPI, serviço |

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
| `POST` | `/references/{id}/notes/midi` | Importa MIDI e substitui as notas (multipart `midi`). |
| `POST` | `/references/{id}/notes/extract` | Extrai a melodia do áudio armazenado. |
| `PATCH` | `/references/{id}/notes/{note_id}` | Atualiza MIDI, início, fim, confiança ou voz de uma nota. |
| `DELETE` | `/references/{id}/notes/{note_id}` | Remove uma nota da sequência. |
| `POST` | `/references/{id}/notes/review` | Marca a sequência como revisada e conclui o processamento. |
| `GET` | `/references/{id}/audio` | Reproduz o áudio original com suporte a `Range`. |
| `DELETE` | `/references/{id}` | Exclui a referência e o áudio associado (204). |

### 6.1 Criação

Campos de formulário: `title` (obrigatório), `artist`, `bpm`, `key_signature`,
`time_signature` (opcionais) e `audio` (arquivo). A referência nasce com
`processing_status = pending` e `data_source = manual`; a criação **não** extrai notas. A
duração e o formato vêm do conteúdo validado.

### 6.2 Importação de MIDI

`POST /references/{id}/notes/midi` recebe um arquivo em `multipart/form-data` com o campo
`midi`, limitado a 2 MiB e 50 mil notas. A leitura com `mido`:

- respeita mudanças de andamento e converte ticks para segundos;
- trata canais como vozes e ignora o canal 9 (percussão);
- preserva notas repetidas e sobreposições;
- fecha notas sem `Note Off` no último instante do arquivo;
- preenche BPM, tonalidade e compasso somente quando a referência ainda não os tem.

A sequência anterior é substituída, fica com `source = midi_import`,
`validation_state = unvalidated` e a referência vai para `needs_review`.

### 6.3 Extração de melodia

`POST /references/{id}/notes/extract` lê o áudio armazenado, reamostra para 22.050 Hz e
executa o mesmo pYIN + segmentação do laboratório. A referência passa por `processing`;
no sucesso, a sequência fica com `source = audio_extraction`,
`validation_state = needs_review` e `extraction_method` registra a versão do analisador.
Se nenhuma nota estável for detectada, a referência fica `failed` e a API devolve
`422 reference_extraction_empty`.

A extração é **síncrona**: ocupa uma thread do servidor e pode demorar em músicas longas.
O frontend usa timeout de 15 minutos para essa chamada.

### 6.4 Revisão e edição

- `PATCH /references/{id}/notes/{note_id}` aceita `midi` (0–127), `start_seconds`,
  `end_seconds`, `confidence` (0–1) e `voice`. O intervalo precisa continuar válido.
- `DELETE /references/{id}/notes/{note_id}` remove apenas a nota indicada.
- Toda edição volta a sequência para `needs_review`.
- `POST /references/{id}/notes/review` marca `validation_state = reviewed` e a referência
  como `completed`. Uma sequência vazia não pode ser revisada.

### 6.5 Reprodução

`GET /references/{id}/audio` devolve o arquivo original com o `Content-Type` derivado do
formato detectado, `Content-Disposition: inline` e suporte a requisições parciais
(`Range`) fornecido pelo `FileResponse`. O nome original é usado apenas na resposta; o
arquivo é localizado pela chave interna. Se o arquivo sumiu, a resposta é
`404 reference_audio_not_found`.

### 6.6 Erros

O envelope de erro existente é preservado: `{"error": {"code", "message"}}`.

| Situação | HTTP | `code` |
| --- | --- | --- |
| Referência inexistente | 404 | `reference_not_found` |
| Notas ainda não definidas | 404 | `reference_notes_not_found` |
| Nota inexistente | 404 | `reference_note_not_found` |
| Áudio da referência ausente | 404 | `reference_audio_not_found` |
| Áudio vazio/inválido, metadados inválidos | 400 | `empty_audio`, `invalid_reference_audio`, `invalid_reference` |
| MIDI vazio/inválido | 400 | `empty_midi`, `invalid_midi` |
| Arquivo acima do tamanho/duração | 413 | `audio_too_large`, `audio_too_long`, `midi_too_large` |
| Extração sem notas estáveis | 422 | `reference_extraction_empty` |
| Falha interna na extração | 500 | `reference_extraction_failed` |
| Falha de escrita/remoção do arquivo | 500 | `reference_storage_error` |
| Corpo/formato inválido | 422 | `validation_error` |

Erros de domínio são traduzidos na rota; o domínio não conhece HTTP.

### 6.7 Configuração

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
│   ├── ReferenceDetail.tsx    # metadados, player, notas e exclusão
│   ├── ReferenceNotesEditor.tsx# MIDI, extração, edição e revisão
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
- **Reproduzir** o áudio original no detalhe com o player nativo do navegador.
- **Importar MIDI** pelo seletor de arquivo; a sequência anterior é substituída.
- **Extrair melodia** do áudio com confirmação explícita, avisando que a análise pode
  demorar e substitui as notas atuais.
- **Editar** nota (MIDI, início, fim e confiança), **remover** nota e **marcar a sequência
  como revisada**.
- **Ver detalhes** de áudio (formato, taxa, canais, tamanho) e da sequência de notas,
  com origem, método, validação e confiança.
- **Editar** título/artista e demais metadados, refletindo a mudança na lista.
- **Excluir** a referência com confirmação explícita, avisando que o áudio também será
  removido.

O cliente HTTP reutiliza `apiRequest` (base URL, timeout, `ApiError`, envelope de erro) e
envia importações como `FormData`, sem definir `Content-Type` manualmente. A URL do player
usa a mesma base configurada (`VITE_API_BASE_URL`).

## 8. Testes

### Backend

| Arquivo | Cobertura |
| --- | --- |
| `tests/test_reference_domain.py` | Invariantes, derivação de nome/oitava/frequência, notas repetidas, polifonia, ordenação, tempos inválidos. |
| `tests/test_reference_repository.py` | CRUD, cascata, integridade referencial, reabertura do banco, substituição de sequência. |
| `tests/test_reference_storage.py` | Chave segura, gravação atômica, idempotência, remoção e limpeza após falha do banco. |
| `tests/test_reference_api.py` | Fluxo completo, listagem, edição, exclusão, áudio no diretório gerenciado, validação de conteúdo, limites, erros e notas. |
| `tests/test_reference_notes_api.py` | Importação MIDI, metadados preenchidos, extração de melodia, streaming do áudio, edição/remoção/revisão e erros. |
| `tests/test_midi_import.py` | Leitura de MIDI, andamento, notas simultâneas/repetidas, percussão, notas sem fim e limites. |

A fixture `client` usa `tmp_path` para banco e áudio, sem tocar `backend/data`.

### Frontend

`tests/referenceFormat.test.mjs` cobre formatação, rótulos, validação de título e BPM,
derivação do título e resumo de notas. `tests/referenceApi.test.mjs` cobre multipart de
áudio e MIDI, JSON de atualização, listagem, consulta, exclusão, extração, edição de notas,
revisão e URL do player com `fetch` simulado.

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

- A extração de melodia é **síncrona** e pode demorar em músicas longas; não há fila,
  cancelamento nem progresso em tempo real.
- pYIN + segmentação são uma heurística: oitavas, vibrato extremo, ruído e instrumentos
  podem gerar notas erradas. A revisão manual existe justamente por isso.
- O MIDI importado não é alinhado ao áudio; a interface não valida se as durações
  coincidem.
- Não é possível adicionar ou dividir notas pela interface; é preciso reimportar MIDI,
  reextrair ou editar as notas existentes.
- A reprodução é simples (player nativo), sem sincronização com a captura ou comparação.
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

## 10. Próximos passos (Marco 2.4+)

1. **Catálogo e seleção de tonalidade** para organizar as referências por prática.
2. **Reprodução sincronizada com a captura** e compensação de latência.
3. **Alinhamento temporal** entre a execução e a referência.
4. **Comparação de afinação, oitava, duração e timing**, com classificação de erros.
5. **Pontuação determinística e relatório visual** no piano roll.
6. **Edição avançada de notas** (adicionar e dividir) e fluxo assíncrono de extração com
   progresso/cancelamento.

O modelo já suporta notas repetidas, múltiplas vozes, origem por nota e versionamento de
schema, evitando migrações estruturais nessas etapas.

## 11. Verificação manual

1. Inicie o backend e o frontend conforme o README.
2. Abra `http://localhost:5173/#library`.
3. Importe um WAV/MP3 curto; confirme a mensagem de duração/formato e o cartão na lista.
4. Reproduza o áudio no player do detalhe.
5. Importe um MIDI com algumas notas e confira a tabela, o BPM/tonalidade preenchidos e o
   estado “Revisão necessária”.
6. Edite uma nota (MIDI, início, fim ou confiança), remova outra e marque a sequência como
   revisada; o estado deve virar “Concluída”.
7. Em outra referência, use **Extrair melodia do áudio** e confirme que as notas aparecem
   com origem “Extração de áudio”.
8. Abra os detalhes, edite título e artista e confirme a atualização na lista.
9. Confira em `backend/data/reference_audio/<id>/audio.<fmt>` que o arquivo existe e que
   o nome enviado não virou caminho.
10. Reinicie o backend e recarregue a página: a referência e as notas devem continuar lá.
11. Exclua com confirmação e verifique que o cartão e o diretório do áudio sumiram.
12. Consulte `http://localhost:8000/docs` e teste os endpoints de lista, detalhe, áudio,
    MIDI, extração, notas, revisão e status.
