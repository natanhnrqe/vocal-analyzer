# 16 — Biblioteca de músicas de referência

> **Marcos 2.1 a 2.8 — concluídos. Marcos 2.9, 2.10 e 2.11 implementados; validação manual
> pendente.**
> A biblioteca importa áudio e MIDI, extrai melodia, revisa notas, exibe um **piano roll com
> playhead sincronizado ao áudio**, **compara uma execução do usuário com a referência** — com
> alinhamento, classificação por nota, pontuação e mapa de três camadas —, permite **cantar
> junto com a referência em tempo real**, **finalizar a execução para revisá-la no mesmo
> editor**, **salvar execuções no histórico para reabrir ou comparar duas tentativas** e
> **avaliar a execução nota a nota de forma explicável**. A voz do microfone aparece como
> trajetória contínua na mesma grade, com readout de nota, Hz, oitava, cents, confiança e
> silêncio; trechos selecionados recebem métricas objetivas, comparação temporal com a
> referência e diagnósticos por nota de afinação, ritmo e estabilidade. O histórico preserva
> somente trajetória, passagens, lacunas e metadados — **o áudio do microfone nunca é gravado**.

## 1. Objetivo e escopo

O treinador vocal precisa de um acervo local de músicas de referência. Cada referência
combina:

- um áudio original (a música ou uma faixa vocal);
- metadados musicais editáveis (título, artista, BPM, tonalidade e compasso);
- uma sequência de notas esperadas, importada de MIDI ou extraída do áudio;
- um estado explícito de processamento e a origem dos dados.

A biblioteca entrega **importar, listar, consultar, editar metadados, consultar o estado,
excluir, reproduzir o áudio em piano roll sincronizado, importar MIDI, extrair melodia,
revisar/editar notas, comparar uma execução com pontuação e relatório, cantar junto com a
referência em tempo real, revisar a execução cantada com métricas objetivas no mesmo editor,
salvar/reabrir/comparar execuções vocais no histórico da referência e avaliar a execução nota a
nota com correspondência, afinação, ritmo, estabilidade e justificativas**.

### Fora do escopo

- Calibração automática da latência do dispositivo (o Marco 2.8 oferece compensação manual).
- Separação de voz (Demucs) e remoção de vocais.
- Ranking, nota final, porcentagem de acerto ou classificação automática de qualidade vocal,
  inclusive na comparação entre execuções salvas.
- Persistir o áudio original do microfone; o histórico guarda apenas dados de análise.
- Alinhamento elástico (DTW) entre execuções ou entre execução e referência.
- Adicionar notas manualmente pela interface ou dividir uma nota em duas.
- Autenticação, multiusuário e servidor remoto.

## 2. Arquitetura

A biblioteca segue a mesma separação do restante do backend: domínio puro, persistência e
armazenamento independentes, casos de uso no serviço e Pydantic apenas na borda HTTP.

```mermaid
flowchart LR
    UI["React<br/>features/library + features/studio"] -->|HTTP| API["FastAPI<br/>api/routes/references.py<br/>api/routes/takes.py"]
    API --> SCHEMA["schemas/reference.py<br/>schemas/comparison.py<br/>schemas/take.py<br/>Pydantic"]
    API --> SVC["services/reference_library.py"]
    API --> TAKES["services/vocal_takes.py"]
    SVC --> DOMAIN["reference/models.py<br/>dataclasses puras"]
    TAKES --> TDOMAIN["takes/models.py<br/>dataclasses puras"]
    SVC --> REPO["persistence/reference_repository.py"]
    TAKES --> TREPO["persistence/take_repository.py"]
    SVC --> STORE["reference/storage.py"]
    SVC --> CMP["audio_engine/comparison.py<br/>alinhamento e pontuação"]
    REPO --> DB[("SQLite<br/>data/vocal_analyzer.sqlite3")]
    TREPO --> DB
    STORE --> FS[("data/reference_audio/<id>/audio.<fmt>")]
```

| Pacote | Responsabilidade | Depende de |
| --- | --- | --- |
| `app/reference/` | Modelos, erros e armazenamento de áudio. | `audio_engine`, stdlib |
| `app/takes/` | Execuções vocais persistidas: validação, passagens, lacunas e resumo. | stdlib |
| `app/persistence/` | Conexão SQLite, migrações e repositórios de referência e execuções. | `reference`, `takes`, stdlib |
| `app/services/reference_library.py` | Casos de uso e consistência banco/arquivo. | domínio, persistência, storage, `audio_engine` |
| `app/services/vocal_takes.py` | Salvar, listar, abrir e excluir execuções de uma referência. | domínio de takes, persistência |
| `app/audio_engine/midi_import.py` | Leitura pura de MIDI (notas, BPM, tonalidade e compasso). | `mido` |
| `app/audio_engine/pitch.py` e `segmentation.py` | Extração de F0 e segmentação usadas na melodia e na execução. | Librosa |
| `app/audio_engine/comparison.py` | Alinhamento, pareamento, classificação e pontuação puros. | `notes`, `contracts` |
| `app/schemas/reference.py` | Contratos HTTP da biblioteca (`from_domain`). | Pydantic |
| `app/schemas/comparison.py` | Contratos HTTP da comparação (`from_domain`). | Pydantic |
| `app/schemas/take.py` | Contratos HTTP do histórico de execuções (`from_domain`). | Pydantic |
| `app/api/routes/references.py` | Endpoints, upload, streaming e tradução de erros. | FastAPI, serviço |
| `app/api/routes/takes.py` | Endpoints do histórico de execuções. | FastAPI, serviço, domínio |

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

### 3.5 `PitchSample` e `PitchTrajectory`

A trajetória vocal é uma série temporal de F0, **separada** da sequência de notas. Ela
existe para mostrar o contorno contínuo que o detector ouviu, sem interferir na
segmentação nem arredondar frequências para MIDI.

`PitchSample`:

| Campo | Regra |
| --- | --- |
| `time_seconds` | Finito, `>= 0`; posição do frame analisado. |
| `frequency_hz` | Finito e `> 0`, ou `None` para um frame sem pitch válido. |
| `confidence` | 0–1. |

`PitchTrajectory` agrupa amostras em ordem temporal **estritamente crescente**, com
`source`, `extraction_method` e `created_at`. As propriedades `duration_seconds`,
`voiced_samples` e `is_empty` são derivadas. Um frame com `frequency_hz = None`
permanece na série como lacuna explícita: nenhuma frequência é inventada.

### 3.6 Execuções vocais persistidas

Arquivo: `backend/app/takes/models.py`. Uma execução pertence a **uma** referência e guarda
apenas o necessário para reconstruir a análise no mesmo piano roll; o áudio do microfone não
entra no domínio nem no banco.

| Classe | Conteúdo |
| --- | --- |
| `TakeObservation` | `time_seconds`, `raw_hz?`, `smoothed_hz?`, `confidence`, `voiced`, `state`. |
| `TakeGap` | `start_seconds` e `end_seconds`, com `end > start`. |
| `TakePass` | Eventos em ordem temporal; uma passagem nunca é unida a outra. |
| `VocalTake` | `reference_id`, `passes`, `name`, `created_at`, `id`, `schema_version`, `client_token?`. |
| `VocalTakeSummary` | Metadados e contagens, sem a trajetória. |

Regras:

- `raw_hz` e `smoothed_hz` são preservados separadamente; nenhuma oitava é deslocada. O
  desenho continua usando `raw_hz ?? smoothed_hz`, como a captura ao vivo.
- `tracking` exige `voiced`, `raw_hz` e `smoothed_hz`; `quiet`/`uncertain` não podem inventar
  `voiced` nem `smoothed_hz`. `raw_hz` pode existir em `uncertain`, como no detector.
- `time_seconds` usa a linha do tempo da referência. Lacunas usam `[start, end)`.
- Limites: nome de 120 caracteres, 64 passagens, 200 mil eventos e 3.600 s por timestamp.
  `client_token` tem até 64 caracteres e torna reenvios idempotentes.
- O nome vazio é substituído por `Execução AAAA-MM-DD HH:MM UTC`, calculado no servidor.
- `duration_seconds` do resumo é o fim da última passagem; a duração da referência não é
  duplicada.

### 3.7 Enums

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
  aplicado. Cada migração roda em transação e é registrada ao final. A versão 3 adiciona o
  histórico de execuções sem recriar nem alterar referências existentes.
- O banco é criado no primeiro uso (`ensure_initialized`), não no import.
- O caminho padrão é `backend/data/vocal_analyzer.sqlite3` (configurável).

### 4.2 Tabelas

```mermaid
erDiagram
    reference_tracks ||--o| reference_audio : "1:1"
    reference_tracks ||--o| reference_note_sequences : "1:1"
    reference_note_sequences ||--o{ reference_notes : "1:N"
    reference_tracks ||--o| reference_pitch_trajectories : "1:1"
    reference_pitch_trajectories ||--o{ reference_pitch_samples : "1:N"
    reference_tracks ||--o{ vocal_takes : "1:N"
    vocal_takes ||--o{ vocal_take_passes : "1:N"
    vocal_take_passes ||--o{ vocal_take_events : "1:N"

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
    reference_pitch_trajectories {
        text track_id PK,FK
        text source
        text extraction_method
        text created_at
    }
    reference_pitch_samples {
        text track_id PK,FK
        int position PK
        real time_seconds
        real frequency_hz
        real confidence
    }
    vocal_takes {
        text id PK
        text reference_id FK
        text name
        int schema_version
        text client_token
        real duration_seconds
        int pass_count
        int sample_count
        int voiced_sample_count
        int gap_count
        text created_at
    }
    vocal_take_passes {
        text take_id PK,FK
        int position PK
    }
    vocal_take_events {
        text take_id PK,FK
        int pass_position PK,FK
        int position PK
        text kind
        real time_seconds
        real start_seconds
        real end_seconds
        real raw_hz
        real smoothed_hz
        real confidence
        int voiced
        text state
    }
```

Integridade:

- `ON DELETE CASCADE` em áudio, sequência, notas, trajetória, amostras, execuções,
  passagens e eventos. Excluir a referência remove tudo; excluir uma execução remove apenas
  suas passagens e eventos.
- `CHECK` reproduz as invariantes do domínio (tamanho/duração positivos, MIDI 0–127,
  `end > start`, confiança 0–1, canais 1–2, Hz nulo ou positivo, estados de execução).
- `UNIQUE(reference_id, client_token)` evita duplicação acidental por reenvio; tokens nulos
  não colidem.
- Índice `reference_notes(track_id, start_seconds)` para leitura ordenada.
- Índice `reference_pitch_samples(track_id, time_seconds)` para a trajetória.
- Índice `vocal_takes(reference_id, created_at DESC, id DESC)` para o histórico.
- O repositório grava a sequência e as notas em uma única transação; `position`
  preserva a ordem. Na extração, notas e trajetória são substituídas na **mesma
  transação**; editar uma nota não apaga o contorno.
- Uma execução é gravada inteira em uma transação: linha de metadados, passagens e eventos.
  A listagem lê apenas `vocal_takes`; passagens e eventos só são carregados no detalhe.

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
`app/schemas/comparison.py`, e traduzem o domínio com `from_domain`.

| Método | Rota | Uso |
| --- | --- | --- |
| `GET` | `/references` | Lista as referências (mais recentes primeiro), sem notas. |
| `POST` | `/references` | Cria a partir de `multipart/form-data` (áudio + metadados). |
| `GET` | `/references/{id}` | Detalhe com áudio, metadados e `note_sequence` (ou `null`). |
| `PATCH` | `/references/{id}` | Atualiza título, artista, BPM, tonalidade e compasso. |
| `GET` | `/references/{id}/status` | Consulta o estado de processamento. |
| `PUT` | `/references/{id}/status` | Atualiza o estado de processamento. |
| `GET` | `/references/{id}/notes` | Consulta a sequência de notas esperadas. |
| `GET` | `/references/{id}/pitch-trajectory` | Consulta o contorno de F0 contínuo (`null` se não existir). |
| `POST` | `/references/{id}/notes/midi` | Importa MIDI e substitui as notas (multipart `midi`). |
| `POST` | `/references/{id}/notes/extract` | Extrai a melodia do áudio armazenado. |
| `PATCH` | `/references/{id}/notes/{note_id}` | Atualiza MIDI, início, fim, confiança ou voz de uma nota. |
| `DELETE` | `/references/{id}/notes/{note_id}` | Remove uma nota da sequência. |
| `POST` | `/references/{id}/notes/review` | Marca a sequência como revisada e conclui o processamento. |
| `POST` | `/references/{id}/compare` | Compara uma execução (multipart `audio`) com as notas esperadas. |
| `GET` | `/references/{id}/takes` | Lista apenas os resumos das execuções salvas. |
| `POST` | `/references/{id}/takes` | Salva uma execução finalizada (JSON, transacional). |
| `GET` | `/references/{id}/takes/{take_id}` | Abre a execução com passagens, lacunas e confiança. |
| `DELETE` | `/references/{id}/takes/{take_id}` | Exclui apenas a execução indicada (204). |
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
A **trajetória vocal completa** (todos os frames de F0, inclusive lacunas) é persistida
na mesma transação; o endpoint de detalhe continua leve e o frontend busca o contorno
separadamente. Se nenhuma nota estável for detectada, a referência fica `failed` e a API
devolve `422 reference_extraction_empty`.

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

### 6.6 Comparação de execução

`POST /references/{id}/compare` recebe o áudio da execução em `multipart/form-data`
(campo `audio`) e dois parâmetros de consulta opcionais:

| Parâmetro | Efeito |
| --- | --- |
| `voice` (inteiro `>= 0`) | Restringe a comparação a uma voz da referência; sem ele, todas as notas são usadas. |
| `start_seconds` (float `>= 0`) | Informa em que instante da referência a execução começa. Sem ele, o deslocamento é estimado. |

A execução é decodificada em memória (até **120 s**, configurável por
`VA_REFERENCE_COMPARISON_MAX_DURATION_SECONDS`, mantendo o limite de 64 MiB do upload) e
passa pelo **mesmo pYIN + segmentação** usados na extração de melodia. Nada é persistido:
a comparação é um cálculo síncrono que devolve o resultado e descarta o áudio. Se a
referência não tiver notas, a resposta é `404 reference_notes_not_found`; se a execução
não tiver nota estável, `422 comparison_no_notes`.

O resultado (`ComparisonResultModel`) traz:

- `alignment_offset_seconds` e `alignment_confidence` do alinhamento global;
- `reference_notes`: apenas as notas da referência que caem no trecho executado, já
  filtradas pela voz;
- `user_notes`: notas detectadas na execução, **já deslocadas para a linha do tempo da
  referência**, com `cents` e `confidence`;
- `user_pitch_trajectory`: frames de F0 da execução com `time_seconds` (já na linha do tempo
  da referência), `frequency_hz` e `confidence`; `frequency_hz: null` representa uma lacuna
  explícita. É a fonte da curva contínua e do readout da execução, sem recalcular pitch no
  frontend;
- `assessments`: uma avaliação por nota de referência (ou por nota extra), com veredito,
  desvio em cents, desvio de ataque, razão de duração e os escores parciais;
- `summary`: contagens por veredito, pontuação geral (0–100), acurácias de afinação,
  tempo e duração, desvio médio absoluto em cents;
- `config`: as tolerâncias efetivamente usadas, para o relatório ser interpretável;
- `algorithm` (pYIN e parâmetros) e `warnings`.

#### Algoritmo (`app/audio_engine/comparison.py`)

O módulo é puro e testado com sequências sintéticas: recebe `ComparableNote` dos dois
lados e devolve `ComparisonResult`, sem HTTP, Librosa ou banco.

1. **Alinhamento global.** Candidatos são os deslocamentos `início_execução −
   início_referência` entre pares de notas (amostra limitada a 200 notas por lado e 24
   notas para gerar candidatos, deslocamento máximo de 30 s). Cada candidato é pontuado
   pela fração de notas de referência com uma nota executada próxima no tempo e de altura
   compatível (mesma altura/semitom vizinho = 1; múltiplos de oitava = 0,45; demais =
   0,05). Empates preferem o deslocamento de menor magnitude. Não há DTW nem alinhamento
   por onsets: é **um único deslocamento constante** para todo o trecho.
2. **Janela avaliada.** Só entram notas de referência que tocam o trecho executado (com a
   margem de `match_window_seconds`). Um trecho curto não é penalizado pelo restante da
   música.
3. **Pareamento monofônico.** Pares dentro de `match_window_seconds` (0,6 s) são ordenados
   por custo (`distância_de_ataque/janela + 0,35 × distância_de_altura`) e casados de forma
   gulosa, um a um. Referências sem par viram `missed`; execuções sem par viram `extra`.
4. **Veredito por nota.** A altura efetiva é `midi + cents/100`. O desvio
   `cents_offset = (altura_execução − altura_referência) × 100` é classificado assim:

   | Veredito | Condição |
   | --- | --- |
   | `correct` | `abs(cents) <= 50` |
   | `octave` | múltiplo inteiro de oitava com resto `<= 50` cents |
   | `wrong_note` | `abs(cents) > 250` |
   | `sharp` / `flat` | demais casos, pelo sinal do desvio |
   | `missed` / `extra` | ausência de par na referência ou na execução |

5. **Escores.** Para cada nota casada:
   `pitch_score = 1 − 0,5·|cents|/50` quando correta, decaindo até zero em 250 cents para
   desafinações; `timing_score = 1 − |Δataque|/0,25 s`; `duration_score = 1 − |razão − 1|/0,5`.
   Todos são limitados a `[0, 1]`. A nota vale `0,6·afinação + 0,2·tempo + 0,2·duração` e a
   pontuação geral é `100 × Σ escores / (notas avaliadas + notas extras)`. Notas faltantes
   e extras valem zero e entram no denominador. `pitch_accuracy` é a fração de notas
   corretas; `timing_accuracy` e `duration_accuracy` são as médias dos escores das notas
   casadas. Os pesos e tolerâncias são fixos e devolvidos em `config`, então o resultado é
   **determinístico e reproduzível** para a mesma análise.

### 6.7 Execuções salvas

O histórico é voluntário: nada é salvo automaticamente ao finalizar uma captura. O botão
**Salvar execução** envia apenas os dados de análise (passagens, observações e lacunas) para
`POST /references/{id}/takes`; o áudio do microfone nunca sai do navegador.

```json
{
  "name": "Tentativa de 14/12",
  "client_token": "9d0f...",
  "schema_version": 1,
  "passes": [
    {
      "events": [
        {
          "type": "observation",
          "time_seconds": 12.34,
          "raw_hz": 196.1,
          "smoothed_hz": 196.3,
          "confidence": 0.93,
          "voiced": true,
          "state": "tracking"
        },
        { "type": "gap", "start_seconds": 13.0, "end_seconds": 13.4 }
      ]
    }
  ]
}
```

Regras do salvamento:

- A referência precisa existir; caso contrário a resposta é `404 reference_not_found`.
- O servidor valida novamente estrutura, timestamps (finitos, `>= 0`, até 3.600 s),
  frequências (positivas quando presentes) e coerência de `state`/`voiced`.
  `tracking` exige `raw_hz` e `smoothed_hz`; `quiet` e `uncertain` não podem declarar
  `voiced` nem `smoothed_hz`. Violações retornam `400 invalid_take` com mensagem explícita.
- `name` é opcional; vazio vira `Execução AAAA-MM-DD HH:MM UTC`, calculado no servidor com
  base em `created_at`.
- `client_token` (até 64 caracteres) é opcional e idempotente: o mesmo token na mesma
  referência devolve a execução já gravada em vez de criar uma duplicata. Tokens nulos não
  colidem.
- Limites: 64 passagens, 200 mil eventos e nome de 120 caracteres. Uma execução é gravada
  inteira em **uma transação** (metadados, passagens e eventos); falha em qualquer etapa não
  deixa resíduo.
- `GET /references/{id}/takes` lê somente a tabela de metadados e devolve resumos ordenados
  por `created_at DESC, id DESC`, sem carregar passagens ou amostras.
- `GET /references/{id}/takes/{take_id}` devolve a execução completa, com os eventos na
  ordem original. Os timestamps já estão na linha do tempo da referência; não há
  reamostragem, decimação nem deslocamento de oitava.
- `DELETE /references/{id}/takes/{take_id}` remove apenas a execução indicada (204).
  A referência e as demais execuções permanecem; excluir a referência remove o histórico
  por cascata.

### 6.8 Erros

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
| Execução sem notas estáveis ou voz sem notas | 422 | `comparison_no_notes` |
| Nenhuma nota de referência no trecho executado | 422 | `comparison_no_reference_notes_in_range` |
| Falha interna na comparação | 500 | `reference_comparison_failed` |
| Falha de escrita/remoção do arquivo | 500 | `reference_storage_error` |
| Execução inexistente no histórico | 404 | `take_not_found` |
| Execução inválida (estrutura, timestamp, frequência, limites) | 400 | `invalid_take` |
| Corpo/formato inválido | 422 | `validation_error` |

Erros de domínio são traduzidos na rota; o domínio não conhece HTTP.

### 6.9 Configuração

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `VA_DATABASE_PATH` | `data/vocal_analyzer.sqlite3` | Banco local. |
| `VA_REFERENCE_AUDIO_DIR` | `data/reference_audio` | Diretório gerenciado do áudio. |
| `VA_REFERENCE_MAX_AUDIO_BYTES` | `67108864` (64 MiB) | Tamanho máximo do upload. |
| `VA_REFERENCE_MAX_DURATION_SECONDS` | `600` | Duração máxima. |
| `VA_REFERENCE_COMPARISON_MAX_DURATION_SECONDS` | `120` | Duração máxima da execução comparada. |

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
│   ├── ReferenceDetail.tsx    # metadados, piano roll, notas e exclusão
│   ├── ReferenceNotesEditor.tsx# MIDI, extração, edição e revisão
│   ├── ReferencePianoRoll.tsx # Canvas 2D, três camadas, zoom e playhead
│   ├── ReferenceComparison.tsx# captura/upload da voz e relatório da comparação
│   ├── ComparisonNoteDetails.tsx # painel compacto da nota selecionada
│   ├── pianoRollModel.ts      # geometria, zoom vertical, hit-test e cores (funções puras)
│   ├── comparisonFormat.ts    # vereditos, camadas, índice por ID e formatação
│   ├── referenceFormat.ts     # funções puras (formatação/validação)
│   └── LibraryPage.css        # identidade visual reaproveitada
├── features/studio/
│   ├── SongStudio.tsx         # editor da referência, transporte, “Cantar junto” e histórico
│   ├── StudioRoll.tsx         # piano roll, zoom, playhead, seleção e camadas de execuções
│   ├── ExecutionReview.tsx    # métricas objetivas do trecho selecionado e comparação
│   ├── TakeHistory.tsx        # salvar, listar, abrir, excluir e selecionar execuções
│   ├── TakeComparison.tsx     # painel das duas execuções na região comum
│   ├── takeFormat.ts          # resumo, ordenação e seleção de até duas execuções
│   ├── takeTransfer.ts        # snapshot ao vivo ↔ contrato persistido, sem decimar
│   ├── takeComparisonModel.ts # cores, lacunas, região comum e métricas por execução
│   ├── useTakeHistory.ts      # estados remotos de listagem/salvamento/abertura/exclusão
│   ├── executionAnalysis.ts   # recorte, lacunas, Hz/cents/estabilidade e pareamento temporal
│   ├── songSession.ts         # reprodução, captura, finalização, latência, seek e pausa
│   ├── songTake.ts            # passagens temporárias da voz e leitura por janela
│   ├── sessionTiming.ts       # relógio audível, alinhamento e repetição de trecho
│   ├── studioRollCanvas.ts    # desenho da grade, blocos, trajetórias e destaques
│   └── useSongSession.ts      # ciclo de vida da sessão
├── audio/live/                # worklet PCM, Worker YIN e pitch tracker existentes
├── services/api/references.ts # cliente HTTP tipado (inclui /compare e /takes)
├── types/reference.ts         # espelho dos contratos Pydantic da biblioteca
├── types/comparison.ts        # espelho dos contratos Pydantic da comparação
├── types/take.ts              # espelho dos contratos Pydantic das execuções
└── utils/errors.ts            # mensagem exibível de falhas
```

Funcionalidades:

- **Listar** a biblioteca em painel próprio, com estado de processamento, duração,
  origem e nome do arquivo.
- **Importar** áudio com título pré-preenchido a partir do nome do arquivo, artista e
  metadados opcionais; erros de validação aparecem no formulário.
- **Ver o piano roll da referência** com as notas coloridas por origem (MIDI, extração,
  manual ou externa), teclado lateral e linhas de oitava.
- **Reproduzir sincronizado**: o playhead acompanha `audio.currentTime` por
  `requestAnimationFrame`, a janela recentraliza quando a reprodução se aproxima da borda
  e um clique no gráfico posiciona o áudio naquele instante. Há zoom (4 s a "Tudo") e um
  controle deslizante de posição; o desenho usa `devicePixelRatio` e `ResizeObserver`.
- **Cantar junto**: ativa o microfone sem criar outra tela; a referência e a voz usam o
  mesmo `AudioContext`, o mesmo playhead e a mesma grade. A voz é desenhada progressivamente
  como trajetória verde-água/ciano, com pitch e oitava reais; silêncio, pausas, buscas e
  repetições criam trechos separados, sem ligações artificiais. O readout mostra nota, Hz,
  oitava, cents em relação à nota mais próxima, confiança e silêncio. A captura fica só em
  memória e é descartada ao trocar de referência ou usar **Descartar execução**.
- **Finalizar e revisar a execução**: **Finalizar execução** desconecta o microfone,
  interrompe a reprodução e preserva a captura em memória. O editor entra em revisão sem abrir
  outra tela; é possível navegar, reproduzir a referência e alternar as camadas de referência
  e execução. **Nova execução** limpa a captura anterior antes de reabrir o microfone.
  Arrastar sobre a grade seleciona um trecho e o painel lateral mostra nota predominante,
  oitava, Hz mediano, cents em relação à nota mais próxima, Hz mínimo/máximo, estabilidade,
  duração analisável, proporção de pitch válido e lacunas (captura, baixa confiança, silêncio).
  Quando há contorno de referência nos mesmos instantes, também mostra frequência de
  referência, frequência capturada, diferença bruta em cents e diferença de oitava. Regiões
  sem pitch confiável não recebem valores inventados. Não há pontuação, nota final, ranking
  nem classificação automática.
- **Salvar no histórico**: depois de finalizar, **Salvar execução** pede apenas um nome
  opcional (sem formulário longo) e grava a trajetória, as passagens, as lacunas e a
  confiança. O salvamento é explícito e idempotente por token; a captura em andamento nunca é
  enviada sozinha. Uma nova captura não sobrescreve execuções salvas.
- **Histórico discreto**: o painel lateral lista nome, data/hora, duração e resumo (passagens,
  amostras com pitch e lacunas). **Abrir** busca o detalhe sob demanda e reconstrói a curva no
  mesmo piano roll, em revisão e sem ligar o microfone; zoom, navegação, playhead, seleção e
  comparação temporal continuam funcionando. **Excluir** pede confirmação e remove só aquela
  execução. A lista cobre carregando, vazio, falha ao carregar, salvando, salvo, falha ao
  salvar, abrindo e falha ao abrir.
- **Comparar duas execuções**: marcar até duas entradas carrega os dois detalhes e desenha
  ambas na mesma grade da referência, com cores distintas e alternância de visibilidade.
  Frequências e oitavas são reais; lacunas aparecem sem ligar os trechos. O painel mostra as
  métricas de cada execução apenas na região temporal comum e avisa quando a correspondência
  não é confiável. Não há ranking, vencedor, nota final, porcentagem de acerto, veredito,
  classificação de qualidade nem DTW.
- **Importar MIDI** pelo seletor de arquivo; a sequência anterior é substituída.
- **Extrair melodia** do áudio com confirmação explícita, avisando que a análise pode
  demorar e substitui as notas atuais.
- **Editar** nota (MIDI, início, fim e confiança), **remover** nota e **marcar a sequência
  como revisada**.
- **Comparar a execução**: gravação pelo microfone (reutiliza `useMicrophone`) ou importação
  de arquivo com a mesma validação do laboratório, escolha opcional da voz e do instante
  inicial. O relatório mostra pontuação geral, acurácias de afinação/tempo/duração, desvio
  médio, confiança do alinhamento, contagens por veredito, avisos e uma tabela por nota.
- **Ver o mapa da comparação** no mesmo piano roll, com três camadas: notas esperadas em
  roxo, notas identificadas coloridas pelo veredito real e a trajetória contínua da execução
  em ciano. Notas faltantes usam contorno tracejado; a legenda também diferencia baixa
  confiança. A janela vertical oferece `Tudo`, 4, 3, 2 e 1 oitava, com auto-fit robusto,
  slider de navegação e retorno ao enquadramento.
- **Selecionar uma nota** no mapa abre um painel compacto com referência, execução, desvio de
  afinação, erro de tempo, duração e contribuição, além do veredito. O readout acompanha o
  playhead e mostra nota/Hz/cents/confiança da execução e a referência correspondente.
- **Ver detalhes** de áudio (formato, taxa, canais, tamanho) e da sequência de notas,
  com origem, método, validação e confiança.
- **Editar** título/artista e demais metadados, refletindo a mudança na lista.
- **Excluir** a referência com confirmação explícita, avisando que o áudio também será
  removido.

O cliente HTTP reutiliza `apiRequest` (base URL, timeout, `ApiError`, envelope de erro) e
envia importações e execuções como `FormData`, sem definir `Content-Type` manualmente. A
comparação usa timeout de 180 s. A URL do player usa a mesma base configurada
(`VITE_API_BASE_URL`).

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
| `tests/test_comparison.py` | Vereditos (correta, aguda, grave, oitava, nota errada, faltante, extra), alinhamento global, escores de tempo/duração, validações. |
| `tests/test_reference_compare_api.py` | Comparação HTTP de execução correspondente, áudio vazio, silêncio, referência sem notas, voz sem notas, `start_seconds` e trajetória `user_pitch_trajectory` alinhada. |
| `tests/test_vocal_takes.py` | Salvar, listar, abrir e excluir execuções; validação de estrutura/timestamps/frequências; lacunas; nome padrão; idempotência por token; cascata; migração de banco existente; referência/execução inexistente. |

A fixture `client` usa `tmp_path` para banco e áudio, sem tocar `backend/data`.

### Frontend

`tests/referenceFormat.test.mjs` cobre formatação, rótulos, validação de título e BPM,
derivação do título e resumo de notas. `tests/referenceApi.test.mjs` cobre multipart de
áudio e MIDI, JSON de atualização, listagem, consulta, exclusão, extração, edição de notas,
revisão, comparação (multipart + query) e URL do player com `fetch` simulado.
`tests/referencePianoRoll.test.mjs` cobre a faixa vertical, marcas de tempo, limites de
janela, recentralização do playhead, opções de zoom, cores por origem, filtragem de notas
visíveis e formatação. `tests/pitchTrajectory.test.mjs` cobre Hz→pitch, lacunas, confiança,
decimação e leitura no playhead. `tests/comparisonLayers.test.mjs` cobre zoom vertical,
auto-fit robusto contra outliers, navegação/enquadramento, hit-testing, camadas por ID,
vereditos, readout, troca de referência e montagem da seleção.

A prática em tempo real é coberta por `tests/songTransport.test.mjs` (relógio audível,
captura sincronizada, timestamps em 44,1/48 kHz, pausa/retomada, seek, repetição,
encerramento, falha de permissão, perda do dispositivo e liberação de recursos) e por
`tests/studioSession.test.mjs` (alinhamento de passagens, leitura no playhead, trechos
separados, descarte, independência entre sessões e incrementalidade da versão da captura).

A revisão do Marco 2.9 é coberta por `tests/songReview.test.mjs` (finalização, liberação do
microfone, preservação e navegação, descarte, nova execução sem contaminação, troca de
referência e ausência de persistência) e por `tests/executionAnalysis.test.mjs` (frequências
correspondentes, Hz→cents, diferença de oitava, regiões sem pitch, pausas/lacunas, passagens
por seek, Hz mínimo/máximo, estabilidade, recorte por janela e ausência de pontuação).

O histórico do Marco 2.10 é coberto por `tests/takeHistory.test.mjs` (conversão ao contrato
persistido sem decimar, reconstrução com timestamps/confiança/lacunas, lacunas sem conexão,
resumo sem carregar amostras, seleção de duas execuções, cliente HTTP, comparação na mesma
janela temporal sem correção de oitava, região comum ausente e abertura em revisão sem
microfone).

A avaliação musical do Marco 2.11 é coberta por `tests/musicalEvaluation.test.mjs` (afinação
dentro/acima/abaixo da referência, oitava sem correção, nota diferente sem virar erro de cents,
início e duração em ms/batidas, BPM ausente, vibrato natural, pitch instável ambíguo, nota
omitida por silêncio, baixa confiança/lacuna/sem captura como não avaliáveis, referência
sobreposta, passagens por seek, notas adicionais, evolução só na mesma região, referência sem
notas, determinismo e ausência de pontuação/ranking/medalha/veredito).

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
- A trajetória mostra o F0 contínuo, mas **não corrige** o detector: saltos de oitava e
  frames de baixa confiança aparecem como estão (atenuados/tracejados). Ela é uma camada
  de leitura, não uma nova segmentação.
- A trajetória da referência é carregada inteira no navegador (≈2 MiB para uma música de
  4 min, ~20 mil amostras). O recorte e a decimação acontecem só no desenho; gravações muito
  longas ainda ocupam memória proporcional à duração.
- Referências antigas, sem extração após a migração 2, não têm trajetória: o piano roll
  mostra apenas os blocos de notas, sem erro.
- O contorno da referência é persistido em tabela própria; ele **não** é reenviado a cada
  edição de nota.
- A trajetória da execução é devolvida **apenas na resposta da comparação** e não é
  persistida. Recarregar a página perde o relatório, a curva e os vereditos. O histórico do
  Marco 2.10 é um caminho separado e explícito: só grava o que o usuário mandar salvar.
- A trajetória da execução é projetada na linha do tempo da referência pelo deslocamento
  global. Se o alinhamento errar, a curva inteira fica deslocada junto com as notas.
- O MIDI importado não é alinhado ao áudio; a interface não valida se as durações
  coincidem.
- Não é possível adicionar ou dividir notas pela interface; é preciso reimportar MIDI,
  reextrair ou editar as notas existentes.
- **Cantar junto** e a **revisão** mostram métricas objetivas, mas não emitem nota final,
  pontuação, ranking, medalha, aprovado/reprovado nem classificação automática de qualidade
  vocal.
- A voz do microfone, as métricas e o histórico da sessão **em andamento** não são
  persistidos automaticamente; recarregar a página, usar **Descartar execução** ou trocar de
  referência descarta a curva. Só o salvamento explícito grava uma execução. Nem o Marco 2.8,
  nem o 2.9, nem o histórico do 2.10 gravam o áudio do microfone.
- O histórico guarda apenas dados de análise. Os limites são 64 passagens, 200 mil eventos e
  timestamps de até 3.600 s; execuções maiores são rejeitadas com `invalid_take` em vez de
  serem truncadas ou decimadas. Não há compactação, expiração nem política de retenção: as
  execuções ficam no SQLite até serem excluídas.
- Abrir uma execução carrega o detalhe completo sob demanda. Uma execução no limite de 200 mil
  eventos pode demorar e ocupar memória proporcional ao tamanho; a decimação continua restrita
  ao desenho. Não há paginação de eventos nem carregamento progressivo.
- A comparação entre execuções usa **apenas a região temporal comum** e o pareamento estrito
  da linha do tempo. Se as passagens não se sobrepõem, não há região comum e nenhuma métrica é
  inventada. Não há alinhamento elástico/DTW, deslocamento global entre execuções, ranking,
  vencedor, nota final, porcentagem de acerto, veredito ou classificação de qualidade.
- A exclusão de uma execução é definitiva e não tem desfazer; a referência e as outras
  execuções não são afetadas.
- A comparação do Marco 2.9 é **temporal**: casa amostras da execução e da referência na mesma
  linha do tempo dentro de uma tolerância fixa. Não há alinhamento elástico/DTW nem correção
  de atraso por trecho; se o cantor acelerar, atrasar ou pular compassos, o trecho fica
  desalinhado e a diferença em cents deve ser lida com cautela.
- A avaliação do Marco 2.11 também é **estritamente temporal**: a correspondência parte da nota
  de referência e do pitch capturado no mesmo intervalo, sem DTW. Se o cantor deslocar uma
  frase inteira ou mudar o andamento local, a nota pode ficar **ambígua** ou **não avaliável**;
  o sistema não força uma correspondência para “consertar” o diagnóstico.
- A avaliação é **monofônica**: `PianoRollNote` não carrega voz, então notas de referência
  sobrepostas são marcadas como **ambíguas** em vez de escolher uma delas. Referências
  polifônicas precisam ser reduzidas a uma melodia para uma leitura nota a nota confiável.
- Silêncio, lacuna de captura, baixa confiança e cobertura parcial **não** viram erro do
  usuário; elas geram **não avaliável** com justificativa. Uma nota só aparece como **sem pitch
  capturado** quando a lacuna de silêncio cobre a maior parte do intervalo, e notas adicionais
  exigem pitch sustentado, duração e amostras mínimas entre notas de referência.
- Os limiares do Marco 2.11 são heurísticas fixas e documentados na seção 14 (confiança 0,5;
  tolerância temporal 0,12 s; início 80 ms; cobertura mínima 30%; mesma nota até 250 ¢;
  oitava consistente com 50 ¢ de resíduo; mínimo de 3 amostras; vibrato 3–10 Hz com extensão
  mínima de 8 ¢; mudança brusca de 150 ¢ em 60 ms; dispersão instável acima de 300 ¢). Eles
  **não** são uma calibração de qualidade vocal e podem precisar de ajuste após validação
  manual com gravações reais.
- O vibrato é detectado por cruzamentos de limiar sobre o desvio em cents; vibrato extremo,
  trêmulo irregular ou ruído podem ser classificados como **instável/ambíguo**. Vibrato natural
  não é tratado como erro por padrão.
- A avaliação não é persistida: ela é calculada sob demanda para a seleção atual e para a
  região comum de duas execuções do histórico. Reabrir a página ou limpar a seleção exige
  recalcular; nada é gravado além da própria execução salva.
- A evolução entre execuções só compara a **mesma região temporal**. Duas tentativas cantadas
  em trechos diferentes não geram deltas, e a mais recente não é promovida a melhor. Não há
  nota final, ranking, medalha, porcentagem de acerto, veredito ou classificação automática de
  qualidade vocal.
- A compensação de latência do Marco 2.8 continua sendo um ajuste manual aplicado à captura;
  a avaliação não estima nem corrige atrasos por trecho.
- A comparação do Marco 2.9 é **temporal**: casa amostras da execução e da referência na mesma
- Silêncio, lacuna de captura e baixa confiança aparecem como lacunas e não entram no cálculo
  de Hz, cents ou estabilidade. Seleções muito curtas podem ter menos de três amostras e
  exibir **dados insuficientes**, sem valores estimados.
- A diferença de oitava só é exibida quando a relação é consistente na maioria das amostras;
  caso contrário aparece como **não consistente**. Nenhuma oitava é deslocada automaticamente
  para aproximar a execução da referência.
- A precisão temporal depende do navegador, do dispositivo e da latência informada. A
  compensação é manual; não há calibração automática.
- O alinhamento é **um deslocamento global**, não um alinhamento elástico por onsets/DTW.
  Se o cantor acelerar, atrasar no meio do trecho ou pular compassos, o pareamento
  piora. Em caso de dúvida, informe `start_seconds` para fixar o início.
- A comparação é **monofônica**: cada nota casa com no máximo uma nota do outro lado.
  Referências polifônicas são avaliadas nota a nota, mas a execução precisa ser melódica;
  selecione a voz quando a sequência tiver mais de uma.
- A pontuação depende da qualidade do pYIN/segmentação na execução: voz com acompanhamento,
  ruído ou oitavas erradas geram vereditos equivocados. Ela **não** é uma medida calibrada
  de afinação absoluta nem de musicalidade.
- A comparação é síncrona (até 120 s de áudio) e **não é persistida**: recarregar a página
  perde o relatório.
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

## 10. Próximos passos (Marco 3.0+)

1. **Validação manual dos Marcos 2.9 a 2.13** com microfone e fones reais e correções de
   usabilidade encontradas nessa validação.
2. **Calibração automática de latência** por retorno de áudio controlado, reduzindo o ajuste
   manual disponível nos Marcos 2.8/2.9.
3. **Alinhamento elástico** (onsets + DTW) no lugar do deslocamento global, tolerando
   mudanças de andamento do cantor. A revisão e a comparação entre execuções continuam usando
   pareamento temporal estrito e não fazem esse alinhamento.
4. **Retenção e organização do histórico** (renomear, exportar, limite de armazenamento e
   eventual compactação), sem introduzir ranking ou nota de qualidade.
5. **Catálogo e seleção de tonalidade** para organizar as referências por prática.
6. **Edição avançada de notas** (adicionar e dividir) e fluxo assíncrono de extração com
   progresso/cancelamento.
7. **Avaliação de Demucs** para isolar vocais, mantendo referências pré-analisadas como
   caminho padrão.

O modelo já suporta notas repetidas, múltiplas vozes, origem por nota e versionamento de
schema, evitando migrações estruturais nessas etapas.

## 11. Verificação manual

1. Inicie o backend e o frontend conforme o README.
2. Abra `http://localhost:5173/#library`.
3. Importe um WAV/MP3 curto; confirme a mensagem de duração/formato e o cartão na lista.
4. Reproduza o áudio no player do detalhe e confira o playhead percorrendo o piano roll;
   use o zoom, arraste o trecho visível e clique no gráfico para mudar a posição.
5. Importe um MIDI com algumas notas e confira a tabela, o BPM/tonalidade preenchidos e o
   estado “Revisão necessária”. As notas devem aparecer no piano roll em azul (MIDI).
6. Edite uma nota (MIDI, início, fim ou confiança), remova outra e marque a sequência como
   revisada; o estado deve virar “Concluída”.
7. Em outra referência, use **Extrair melodia do áudio** e confirme que as notas aparecem
   com origem “Extração de áudio”. A linha ciano da trajetória deve aparecer junto aos
   blocos; trechos de baixa confiança ficam tracejados e lacunas não são ligadas.
8. Reproduza a referência e confira o readout no canto do piano roll (nota, Hz e cents)
   acompanhando o playhead; em silêncio deve mostrar “Sem pitch detectado”. Edite uma
   nota e confirme que a trajetória permanece.
9. Clique em **Cantar junto**, permita o microfone e use fones. Reproduza e cante a
   referência; confirme a curva verde-água sobre a grade, o readout (nota, Hz, oitava,
   cents e confiança) e o estado de silêncio ao parar de cantar.
10. Cante em outra oitava, com vibrato e pausas; confirme que a curva preserva a altura
    absoluta e que pausas, buscas e repetições abrem trechos separados, sem linhas
    artificiais.
11. Pause, retome, arraste a régua e use **Música inteira**; confirme que a voz e a
    referência permanecem alinhadas. Use **Enquadrar vozes** se a extensão sair da grade.
12. Encerre o canto e troque de referência; confirme que a curva anterior não reaparece.
    **Descartar execução** limpa a captura sem apagar a referência.
13. Abra os detalhes, edite título e artista e confirme a atualização na lista.
14. Confira em `backend/data/reference_audio/<id>/audio.<fmt>` que o arquivo existe e que
    o nome enviado não virou caminho.
15. Reinicie o backend e recarregue a página: a referência, as notas e a trajetória devem
    continuar lá.
16. Em **Comparar sua execução**, grave um trecho curto cantando as notas da referência (ou
    importe um WAV) e clique em **Comparar execução**. Confira a pontuação, o mapa com as
    três camadas (referência, execução e trajetória) e a tabela por nota.
17. No mapa, alterne o zoom vertical entre `Tudo`, 2 e 1 oitava, use o slider de navegação e
    **Enquadrar**; confirme que a janela horizontal não perde o instante atual e que a
    reprodução não reposiciona a janela vertical depois de um ajuste manual.
18. Clique em uma nota e confira o painel compacto com referência, execução, desvio, tempo e
    duração. Mova o playhead para perto de 180 s e confira o readout com a execução e a
    referência; em silêncio deve aparecer “Sem pitch detectado”.
19. Cante uma oitava acima de propósito e confirme o veredito “Oitava”.
20. Exclua com confirmação e verifique que o cartão e o diretório do áudio sumiram.
21. Consulte `http://localhost:8000/docs` e teste os endpoints de lista, detalhe, áudio,
    MIDI, extração, notas, trajetória, revisão, comparação e status.

## 12. Verificação manual do Marco 2.9

> **Não executada neste ambiente.** A validação abaixo exige microfone e fones físicos e o
> arquivo local `test/Radiohead - Creep (Vocals Only).wav`. O ambiente de desenvolvimento
> usado para implementar o marco não oferece entrada de áudio confiável; por isso o Marco 2.9
> permanece **implementado, mas não declarado concluído** até esta verificação.

Pré-requisitos: backend e frontend em execução, referência importada a partir de
`test/Radiohead - Creep (Vocals Only).wav`, microfone e fones conectados, volume da referência
audível e **Ajustes do microfone** disponíveis.

1. **Preparação**: clique em **Cantar junto** e confirme o estado “Preparando captura…” até a
   permissão ser concedida; o botão vira **Finalizar execução**.
2. **Captura**: reproduza e cante; confirme a trajetória ciano/verde-água, o playhead e o
   readout de nota/Hz/oitava/cents/confiança acompanhando a mesma linha do tempo.
3. **Pausa**: pause a reprodução; a captura para e o estado mostra “Captura pausada”. Retome
   e confirme que a curva continua sem ligar o trecho pausado ao retomado.
4. **Finalização**: clique em **Finalizar execução**; o microfone é liberado, a posição é
   preservada, o estado mostra “Execução finalizada · revisão” e a curva continua visível sem
   novos dados.
5. **Navegação sem captura**: reproduza a referência, arraste a régua, use zoom horizontal e
   vertical e alterne **Referência**/**Execução**; confirme que eixos, playhead, zoom e
   navegação são compartilhados e que ocultar uma camada não apaga a outra.
6. **Seleção e métricas**: arraste sobre um trecho cantado e confirme nota predominante,
   oitava, Hz mediano, cents vs. nota mais próxima, Hz mínimo/máximo, estabilidade, duração
   analisável, proporção de pitch válido e lacunas. Selecione um trecho silencioso e confirme
   **dados insuficientes**, sem valores inventados.
7. **Referência correspondente**: no mesmo trecho, confira frequência de referência,
   frequência capturada, diferença bruta em cents e diferença de oitava. Confirme que os
   cents “vs. nota mais próxima” e “vs. referência” são exibidos como medidas distintas.
8. **Oitava e desalinhamento**: cante deliberadamente uma oitava acima/abaixo e depois
   atrase/acelere no meio do trecho. Confirme que a oitava real é preservada, que a diferença
   de oitava aparece quando consistente e que o desalinhamento limita o pareamento temporal
   sem correção automática/DTW.
9. **Nova execução e descarte**: use **Nova execução**, confirme que a captura anterior é
   limpa antes de abrir o microfone e que a nova curva não mistura amostras antigas. Use
   **Descartar execução** e confirme que a curva e o painel de revisão somem.
10. **Troca de referência e memória**: troque de referência e volte; confirme que a execução
    anterior não reaparece, que nenhum áudio foi gravado em disco e que recarregar a página
    perde a captura. Confirme também que não há nota final, pontuação, ranking ou medalha.

## 13. Verificação manual do Marco 2.10

> **Não executada neste ambiente.** Assim como o Marco 2.9, esta verificação exige microfone
> e fones físicos e o arquivo local `test/Radiohead - Creep (Vocals Only).wav`. O Marco 2.10
> permanece **implementado, mas não declarado concluído** até a execução deste roteiro.

Pré-requisitos: backend e frontend em execução, referência importada de
`test/Radiohead - Creep (Vocals Only).wav`, microfone e fones conectados e a referência aberta
na Biblioteca.

1. **Captura**: use **Cantar junto**, reproduza um trecho curto e confirme a trajetória, o
   playhead e o readout antes de finalizar.
2. **Finalização**: clique em **Finalizar execução**, confirme que o microfone é liberado e que
   **Salvar execução** aparece apenas com uma captura finalizada.
3. **Salvar sem nome**: deixe o nome vazio e salve; confirme o nome padrão
   `Execução AAAA-MM-DD HH:MM UTC`, o estado “salvo” e a entrada no topo do histórico.
4. **Salvar com nome**: cante outra passagem, salve com um nome curto e confirme que as duas
   entradas coexistem, com data/hora, duração e resumo corretos.
5. **Recarregar**: recarregue a página e reabra a referência; confirme que o histórico continua
   listado, que a lista mostra só resumos e que nenhuma captura viva é restaurada sozinha.
6. **Abrir**: clique em **Abrir** em uma execução e confirme que a curva, as passagens, as
   lacunas e a confiança voltam ao piano roll, em revisão e **sem ativar o microfone**.
7. **Navegação**: reproduza a referência, arraste a régua, use zoom horizontal/vertical e
   selecione um trecho; confirme que playhead, zoom, navegação e seleção continuam
   compartilhados e que a execução aberta não é alterada.
8. **Nova captura**: use **Nova execução**, cante e finalize sem salvar; confirme que a captura
   nova não sobrescreve a execução aberta nem cria entrada automática no histórico.
9. **Excluir**: exclua uma execução com confirmação e confirme que só ela desaparece; a
   referência e a outra execução continuam abrindo normalmente. Repita com a execução aberta e
   confirme que o piano roll é limpo sem apagar a referência.
10. **Comparar**: marque duas execuções e clique em **Comparar**; confirme as duas trajetórias
    na mesma grade da referência, com cores distintas, eixos, oitavas e frequências reais.
11. **Visibilidade e lacunas**: oculte e reexiba cada trajetória; confirme que ocultar uma não
    apaga a outra e que lacunas aparecem sem linhas ligando os dois lados.
12. **Métricas comparativas**: confira as métricas de cada execução apenas na região temporal
    comum, sem ranking, vencedor, nota final, porcentagem de acerto, veredito ou classificação.
    Se as passagens não se sobrepuserem, confirme o aviso de ausência de região comum.
13. **Falhas e limites**: pare o backend e confirme os estados de falha ao carregar, salvar,
    abrir, excluir e comparar, com nova tentativa disponível. Confirme que o áudio do microfone
    não aparece em `backend/data` e que nenhum arquivo de teste foi versionado.

## 14. Avaliação musical do Marco 2.11

> **Estratégia documentada para orientar a implementação.** A avaliação é descritiva e
> explicável: não existe nota final, ranking, medalha, porcentagem de acerto, veredito ou
> classificação de qualidade vocal. A validação manual deste marco também **não foi executada**
> neste ambiente físico; o roteiro está no fim desta seção.

### 14.1 Dados usados (e não usados)

A avaliação parte do que já existe, sem duplicar cálculos nem mudar o detector:

- notas de referência (`midi`, `start_seconds`, `end_seconds`) e a trajetória vocal da
  referência, quando disponível para leitura;
- execução em memória ou persistida: observações com `raw_hz`/`smoothed_hz`, `confidence`,
  `voiced`, `state`, passagens separadas por seek e lacunas explícitas `[start, end)`;
- janela temporal selecionada no piano roll e BPM da referência, quando cadastrado.

A exibição usa `raw_hz ?? smoothed_hz`, como o restante do editor. `smoothed_hz` **não** é
recalculado nem inventado quando a captura é `quiet`/`uncertain`. A avaliação não lê áudio,
não persiste resultados e não altera a segmentação do backend. `executionAnalysis.ts` expõe
`collectExecutionData` para que a revisão de região e a avaliação por nota leiam exatamente os
mesmos eventos, intervalos e limiar de confiança.

### 14.2 Correspondência referência ↔ execução

1. Cada nota de referência que toca a janela é avaliada no **próprio intervalo** `[start, end)`.
2. O pitch capturado é procurado apenas dentro desse intervalo; notas próximas no tempo não são
   assumidas como a mesma nota musical.
3. A nota é **ambígua** quando há outra nota de referência sobreposta ao seu intervalo. Não se
   escolhe uma voz ou uma das notas por proximidade.
4. A nota é **não avaliável** quando a lacuna de captura, a baixa confiança ou a cobertura
   parcial dominam o intervalo, com justificativa específica.
5. Uma nota só é **sem pitch capturado** quando há silêncio (`voiced=false`/sem F0) cobrindo a
   maior parte do intervalo. Silêncio não é automaticamente erro do usuário.
6. **Notas adicionais** são trechos de pitch sustentado dentro dos limites da referência que não
   se sobrepõem a nenhuma nota esperada, com duração e número mínimo de amostras.
7. Passagens separadas por seek continuam separadas: uma lacuna entre passagens nunca é ligada
   por interpolação nem tratada como uma nota longa.
8. Não há DTW nem alinhamento elástico. Se a correspondência temporal não for confiável, a
   região é marcada como não avaliável ou ambígua em vez de gerar um diagnóstico definitivo.

O pareamento usa tolerância temporal padrão de **0,12 s** para os limites da janela e exige no
mínimo **3 amostras válidas** para uma nota ser medida.

### 14.3 Afinação

Para cada amostra capturada dentro da nota:

```
cents = 1200 × log2(frequência_capturada / frequência_referência)
```

- A frequência de referência vem do MIDI da nota (`midiToFrequency`), não de uma nota corrigida.
- O resultado mostra frequência esperada, frequência capturada mediana, mediana dos cents,
  desvio absoluto mediano, distribuição p10–p90 e contagem de notas acima/abaixo/dentro.
- **Dentro da tolerância** usa ±50 ¢. Entre 50 ¢ e 250 ¢ a nota continua **correspondente**, mas
  o motivo é **acima** ou **abaixo** da referência.
- A diferença de oitava só é declarada quando o resíduo em relação a múltiplos de 1200 ¢ é
  consistente (≤ 50 ¢) em pelo menos 80% das amostras. Uma oitava acima/abaixo é um estado
  próprio; **nunca** se desloca a frequência capturada para a oitava da referência.
- Fora de ±250 ¢ sem relação de oitava consistente, a nota é **diferente**; isso não é lido como
  desafinação em cents da nota esperada.

### 14.4 Ritmo

- **Início**: diferença entre o começo do trecho capturado e o início da nota, em ms. Com BPM,
  também em batidas (`ms / (60000 / BPM)`). A tolerância padrão é 80 ms; abaixo disso é
  **antecipado**, acima é **atrasado**.
- **Duração**: diferença e razão entre a duração capturada e a esperada. Razão < 0,6 é **curta**;
  > 1,5 é **longa**. O fim capturado é limitado pelo início da próxima nota e por uma margem de
  0,5 s, para não atribuir a uma nota o sustain da seguinte.
- **Sustentação/interrupção**: uma nota é **interrompida** quando há um salto de captura maior
  que 0,08 s dentro dela; caso contrário e com duração razoável, é **sustentada**.
- A compensação de latência do Marco 2.8 já foi aplicada aos timestamps da captura. A avaliação
  não refaz esse alinhamento.
- Sem BPM cadastrado, o ritmo aparece apenas em ms e o painel avisa que as batidas não estão
  disponíveis.

### 14.5 Estabilidade

- Desvio-padrão do pitch contínuo em cents, desvio mediano absoluto e dispersão p10–p90.
- **Vibrato** é detectado por extensão (p10–p90 ≥ 8 ¢) e taxa de cruzamentos entre 3 e 10 Hz.
  Vibrato natural é informativo e **não** vira erro por padrão.
- Mudanças bruscas são medidas entre amostras vizinhas separadas por até 60 ms; saltos acima de
  150 ¢ são contados, mas não viram veredito isolado.
- Dispersão acima de 300 ¢ marca a nota como **ambígua/instável**, pois a leitura de afinação
  deixa de ser confiável.
- A proporção de baixa confiança é registrada por nota; quando domina o intervalo, a nota é
  **não avaliável** em vez de receber um diagnóstico.

### 14.6 Omitidas, adicionais, ambíguas e não avaliáveis

| Estado | Critério resumido | O que o painel mostra |
| --- | --- | --- |
| Correspondente | pitch válido cobrindo a nota; cents dentro/depois de ±50 ¢ | afinação, oitava, início, duração, estabilidade, confiança |
| Oitava | relação de oitava consistente | oitava acima/abaixo, frequência real preservada |
| Nota diferente | altura fora da nota, sem relação de oitava | “não tratada como desafinação desta nota” |
| Sem pitch capturado | silêncio cobre a maior parte da nota | justificativa de pausa/respiração/escolha |
| Nota adicional | pitch sustentado fora de qualquer nota, entre a primeira e a última | Hz/nota capturada, estabilidade |
| Ambígua | referência sobreposta ou pitch instável | motivo e ausência de veredito |
| Não avaliável | lacuna de captura, baixa confiança, poucas amostras ou cobertura parcial | motivo e cobertura, sem valores inventados |

### 14.7 Evolução entre execuções

A comparação de duas execuções salvas usa o histórico do Marco 2.10 e calcula a avaliação de
cada uma **na mesma região temporal comum**. Os deltas mostram valor anterior → posterior e a
diferença para desvio absoluto mediano, início mediano, razão de duração, estabilidade, notas
confiáveis, sem pitch, adicionais e oitavas. A ordem é apenas a ordem escolhida no histórico:
**a execução mais recente não é promovida a melhor**. Regiões diferentes não geram deltas e o
painel avisa que a evolução não é comparável.

### 14.8 Visualização no piano roll

- A camada **Diagnóstico** é exibida ao lado de **Referência** e **Execução** e pode ser
  ocultada a qualquer momento; ela só aparece quando há uma seleção com avaliação.
- Cada nota recebe um traço curto e discreto na cor do estado, sob a nota, sem substituir as
  notas/curva âmbar da referência nem a trajetória ciano/verde-água.
- Eixos, zoom, playhead, navegação, seleção e comparação continuam compartilhados. Não há outra
  página, editor ou piano roll.
- Ao selecionar uma nota ou região, o painel lista as notas avaliadas; cada item abre
  correspondência, afinação, oitava, início/duração, estabilidade, confiança, cobertura e
  justificativa. Clicar em uma nota avaliada pode selecioná-la no piano roll.

### 14.9 Limiares padrão

| Parâmetro | Valor |
| --- | --- |
| Confiança mínima da amostra | 0,5 |
| Tolerância temporal da janela | 0,12 s |
| Tolerância de início | 80 ms |
| Janela para início antecipado | 0,2 s |
| Margem de fim atrasado | 0,5 s |
| Cobertura mínima da nota | 30% |
| Mesma nota (cents) | 250 ¢ |
| Resíduo de oitava consistente | 50 ¢ em ≥ 80% das amostras |
| Duração mínima de nota adicional | 0,12 s |
| Amostras mínimas por nota | 3 |
| Interrupção | salto > 0,08 s |
| Extensão mínima de vibrato | 8 ¢ |
| Taxa de vibrato | 3–10 Hz |
| Mudança brusca | 150 ¢ em até 60 ms |
| Dispersão instável | > 300 ¢ |

### 14.10 Testes automatizados

`tests/musicalEvaluation.test.mjs` cobre: afinação dentro/acima/abaixo; oitava sem correção;
nota diferente sem virar erro de cents; início e duração em ms e batidas; BPM ausente; vibrato
natural; pitch instável; nota omitida por silêncio; baixa confiança, lacuna e ausência de
captura como não avaliáveis; referência sobreposta; passagens por seek; notas adicionais;
evolução só na mesma região; referência sem notas; determinismo; e ausência de
pontuação/ranking/medalha/veredito.

### 14.11 Verificação manual do Marco 2.11

> **Não executada neste ambiente.** Exige microfone e fones físicos e o arquivo local
> `test/Radiohead - Creep (Vocals Only).wav`. O marco permanece **implementado, mas não
> declarado concluído** até a execução deste roteiro.

Pré-requisitos: backend e frontend em execução, referência importada de
`test/Radiohead - Creep (Vocals Only).wav` (com BPM cadastrado e notas de referência), microfone
e fones conectados, volume da referência audível e **Ajustes do microfone** disponíveis.

1. **Seleção**: cante um trecho, finalize a execução e arraste sobre a grade; confirme que o
   painel **Avaliação musical** aparece com contagens, avisos e métricas, e que **Selecionar
   execução inteira** avalia todas as notas do trecho cantado.
2. **Afinação dentro**: cante uma nota estável próxima da referência; confirme a nota
   **correspondente**, cents medianos próximos de zero, distribuição p10–p90 e tendência
   “dentro”.
3. **Acima/abaixo**: repita deliberadamente um pouco acima e um pouco abaixo; confirme os
   estados **acima/abaixo**, os cents com sinal e a contagem correspondente, sem nota final.
4. **Oitava**: cante uma oitava acima e depois abaixo; confirme **diferença de oitava**,
   frequência capturada real (sem correção) e o aviso de que a frequência não foi deslocada.
5. **Nota diferente**: cante uma altura claramente fora da nota esperada; confirme **nota
   diferente** e a justificativa de que não foi tratada como desafinação em cents.
6. **Início**: entre antes e depois do ataque da nota; confirme **antecipado/atrasado** em ms e,
   com BPM cadastrado, em batidas. Remova o BPM e confirme que o painel passa a mostrar apenas
   ms, com aviso.
7. **Duração**: sustaine além e corte antes do fim da nota; confirme **longa/curta**,
   **sustentada/interrompida** e a razão de duração.
8. **Estabilidade e vibrato**: cante uma nota com vibrato natural e outra com oscilação
   exagerada; confirme que o vibrato é informativo e que a oscilação extrema vira **ambígua**
   sem veredito de erro.
9. **Silêncio e baixa confiança**: cante apenas parte de uma nota, faça uma pausa e afaste-se do
   microfone; confirme **sem pitch capturado** ou **não avaliável** com justificativa, sem
   valores inventados e sem tratar silêncio como erro.
10. **Lacuna e seek**: pause/retome ou faça seek durante a captura; confirme que as passagens
    continuam separadas, que a lacuna não é ligada e que a nota afetada fica **não avaliável**
    quando a correspondência não é confiável.
11. **Omitidas/adicionais/sobrepostas**: pule uma nota esperada, cante uma nota extra entre duas
    notas e, se a referência tiver notas sobrepostas, confirme **sem pitch capturado**,
    **nota adicional** e **ambígua** conforme o caso.
12. **Camada e detalhe por nota**: mostre e oculte **Diagnóstico**; confirme que notas, curva
    âmbar, trajetória ciano/verde-água, eixos, zoom, playhead e seleção permanecem intactos.
    Abra uma nota avaliada e confira correspondência, afinação, início/duração, estabilidade,
    confiança e justificativa; use o botão para selecioná-la no piano roll.
13. **Evolução e limites**: salve duas execuções, abra **Comparar** e confirme a avaliação de
    cada uma na região comum, os deltas “anterior → posterior” e o aviso de que não há ranking
    nem melhor execução. Compare trechos diferentes e confirme que a evolução fica indisponível.
    Pare o backend e confirme os estados de falha; verifique que nenhum áudio do microfone foi
    gravado em `backend/data` e que o arquivo de teste não foi versionado.

## 15. Treinamento vocal orientado pelos diagnósticos do Marco 2.12

> **Estratégia e estado.** O treinamento reaproveita o editor, o piano roll, o transporte, a
> captura e a avaliação do Marco 2.11; não há página, piano roll ou transporte paralelo. A
> validação manual deste marco também **não foi executada** neste ambiente físico; o roteiro está
> no fim desta seção.

### 15.1 Seleção e configuração do trecho

O trecho praticado é uma janela temporal `[início, fim)` da referência, escolhida por uma das
origens registradas em `practiceModel.ts`:

- **Nota selecionada**: clique em uma nota do piano roll ou seleção pelo painel de diagnóstico
  (o botão “Selecionar nota no piano roll” da avaliação musical) usa o intervalo da nota.
- **Várias notas consecutivas**: `Shift+clique` em outra nota ou `Shift+setas` estende a partir
  da âncora; o intervalo cobre as notas entre as duas pontas na ordem da referência.
- **Seleção na grade**: o arraste temporal já existente no editor define o trecho. A seleção
  continua compartilhada com a revisão da execução e com os diagnósticos.
- **Ajuste manual**: os campos de início e fim aceitam segundos dentro da duração da referência;
  um limite nunca cruza o outro e o trecho mínimo é 0,12 s.

A configuração (`PracticeConfig`: limites, repetição e origem) é separada do estado da sessão.
O trecho é convertido em `PlaybackExcerpt { start, end, repeat }` sem qualquer campo de
velocidade ou de alteração de frequência.

### 15.2 Ciclo de vida da sessão e liberação de recursos

A prática estende `songSession.ts`, sem novo transporte:

- `startPractice(excerpt)` inicia a reprodução limitada ao trecho e marca `practice = true`. O
  microfone é opcional: sem ele a reprodução funciona e o painel apenas informa que falta captura.
- Pausar e retomar pelo transporte existente preserva o modo de prática e o trecho; retomar usa o
  mesmo relógio audível, compensação de latência e captura do Marco 2.8.
- **Encerrar prática** (`endPractice`) para a reprodução, remove o trecho ativo, libera o
  microfone e preserva a execução em memória e o trecho praticado para revisão e salvamento.
- **Parar**, **seek** e troca de referência encerram o modo de prática; descartar, iniciar nova
  execução ou limpar a execução limpam também os trechos praticados. Trocar de referência desmonta
  a sessão e libera `AudioContext` e microfone como antes.
- O estado da captura, a gravação e a liberação do microfone continuam os mesmos do Marco 2.10:
  o áudio do microfone nunca é persistido.

### 15.3 Repetição manual e automática

- **Repetição manual**: “Reiniciar trecho”/“Praticar de novo” reinicia a passagem do início do
  trecho.
- **Repetição automática**: liga `source.loop`, `loopStart` e `loopEnd` no mesmo
  `AudioBufferSourceNode`. Cada volta é uma passagem separada: `alignCapturePasses` particiona os
  eventos por passagem e `take.breakPass()` impede ligar o fim de uma volta ao início da seguinte.
  Os timestamps continuam no relógio da referência, sem misturar tentativas.
- Alternar a repetição durante a prática reinicia o trecho com o novo modo, sem duplicar a
  região associada.

### 15.4 Sincronização e avaliação sob demanda

A reprodução limitada e a repetição usam o mesmo relógio audível e a mesma compensação de
latência já existentes; a captura não foi reimplementada. A avaliação do trecho e o feedback só
rodam quando a seleção, o trecho ou a versão da execução mudam — nunca a cada avanço do playhead.
O feedback reutiliza `evaluateExecutionRegion` de `musicalEvaluation.ts`, o mesmo núcleo do
Marco 2.11, sem novo detector nem novo cálculo de notas.

**Velocidade de reprodução não foi incluída.** `AudioBufferSourceNode.playbackRate` resampleia o
áudio e desloca todas as frequências, o que tornaria a referência e a avaliação de afinação
inconsistentes (e exigiria alterar frequências usadas na avaliação). O controle de velocidade
foi omitido e a reprodução permanece em 1,0×.

### 15.5 Associação execução ↔ trecho

A persistência reaproveita `vocal_takes` do Marco 2.10 com a **migration 4**, que adiciona
`practice_start_seconds` e `practice_end_seconds` (nulos, `início >= 0`, `fim > início`).
`SCHEMA_VERSION` dos eventos permanece 1 porque o formato das passagens não mudou; takes antigos
continuam válidos com os campos nulos.

- Só há associação quando todos os trechos usados na execução são equivalentes (tolerância de
  0,05 s nos dois limites); nesse caso o resumo lista “trecho m:ss – m:ss”.
- Se a execução praticou dois trechos diferentes, ou cantou fora do trecho durante a captura, ela
  é salva **sem** associação em vez de receber um rótulo falso.
- Salvar continua sendo uma ação explícita; nada é salvo automaticamente. Reenvios usam o mesmo
  `client_token` idempotente.
- Abrir uma tentativa salva restaura o trecho associado no estado da sessão, sem iniciar prática
  nem microfone.

### 15.6 Feedback contextual

O painel de prática mostra apenas o essencial do trecho atual, priorizando o diagnóstico da
região:

- cobertura de pitch e quantidade de notas com correspondência confiável;
- desvio absoluto mediano, distribuição p10–p90, início mediano, duração mediana e estabilidade;
- contagens de oitava, notas sem pitch e adicionais quando existem;
- até três notas fora da tolerância como “pontos a observar”, com status e justificativa; o
  restante fica no detalhe da revisão.

Com dados insuficientes (sem notas de referência, cobertura de pitch < 50% ou nenhuma nota com
correspondência confiável) o painel **não** dá diagnóstico definitivo e explica o motivo. Vibrato
não é penalizado e nenhuma frequência é corrigida de oitava, seguindo o Marco 2.11. Não há nota,
pontuação, percentual único ou ranking.

### 15.7 Evolução por trecho equivalente

`practiceEvolution.ts` considera apenas tentativas salvas cujo trecho persistido é equivalente ao
trecho atual. Os detalhes são buscados sob demanda e avaliados na região exata do trecho, com o
mesmo `evaluateExecutionRegion`. O painel mostra faixas descritivas (mínimo–máximo) de cobertura,
desvio absoluto mediano, início, duração e estabilidade, além do total de oitavas, sem pitch e
adicionais; cada tentativa aparece em ordem cronológica e continua listada mesmo com cobertura
insuficiente, com o motivo explícito.

Tentativas com cobertura insuficiente ficam fora do resumo agregado e o painel avisa que são
necessárias ao menos duas tentativas com cobertura suficiente. A ordem cronológica não indica que
a mais recente é melhor; não existe ranking, medalha ou escolha de melhor tentativa. A evolução
também não recalcula nada a cada playhead e não compara trechos diferentes.

### 15.8 Limitações conhecidas

- Sem controle de velocidade, pela inviabilidade técnica de manter o pitch avaliado.
- O feedback por nota depende de notas de referência analisadas e de captura com confiança.
- A equivalência de trecho é aproximada pela tolerância de 0,05 s; diferenças maiores geram
  grupos distintos.
- A evolução usa apenas tentativas persistidas com trecho associado; execuções antigas ou com
  trechos misturados não participam.
- A validação manual física dos Marcos 2.9–2.13 permanece pendente.

### 15.9 Testes automatizados

- `frontend/tests/practice.test.mjs`: normalização de limites, seleção por notas consecutivas,
  ajuste sem cruzar limites, trecho sem campo de velocidade, equivalência/associação (incluindo
  trechos misturados), evolução apenas em trechos equivalentes, cobertura insuficiente e ausência
  de ranking/pontuação.
- `frontend/tests/songTransport.test.mjs`: reprodução limitada ao trecho, retomada em prática,
  repetição automática com `loop` e passagens separadas, múltiplos trechos sem fusão, encerramento
  da prática, limpeza da associação ao gravar fora do trecho e revisão de take salvo.
- `frontend/tests/takeHistory.test.mjs`: contrato de passagens/trecho e resumo do histórico.
- `backend/tests/test_vocal_takes.py`: migration 4 legada, validação do trecho, persistência,
  leitura, listagem e API.

### 15.10 Verificação manual do Marco 2.12

> **Não executada neste ambiente.** Exige microfone e fones físicos e o arquivo local
> `test/Radiohead - Creep (Vocals Only).wav`. O marco permanece **implementado, mas não declarado
> concluído** até a execução deste roteiro com os 13 cenários abaixo.

Pré-requisitos: backend e frontend em execução, referência importada de
`test/Radiohead - Creep (Vocals Only).wav` com notas de referência, microfone e fones conectados.

1. **Nota**: clique em uma nota do piano roll; confirme o painel **Prática por trecho** com os
   limites da nota, origem “nota selecionada” e o trecho destacado na grade.
2. **Notas consecutivas**: use `Shift+clique` e `Shift+setas`; confirme que o trecho cobre as
   notas entre as duas pontas e mostra a origem “notas consecutivas”.
3. **Região manual**: arraste sobre a grade e ajuste início/fim; confirme que os limites não se
   cruzam, respeitam a música e mostram a origem correspondente.
4. **Diagnóstico**: cante e revise um trecho, selecione uma nota no painel de avaliação e confirme
   que a prática passa a usar o intervalo dessa nota; selecione uma região e confirme o uso da
   seleção existente.
5. **Iniciar prática**: clique em **Iniciar prática** com o microfone desligado e depois ligado;
   confirme reprodução limitada ao trecho, mesmo piano roll, mesmo playhead e microfone
   opcional. A velocidade permanece 1,0×.
6. **Pausa, retomada e reinício**: pause, retome e use **Reiniciar trecho**; confirme que o trecho
   e o modo de prática são preservados e a captura continua sincronizada.
7. **Repetição automática**: marque **Repetir automaticamente**, cante duas voltas e confirme que
   cada passagem é separada, que a trajetória não liga fim ao início e que os timestamps não se
   misturam.
8. **Encerrar prática**: use **Encerrar prática**; confirme que o áudio para, o microfone é
   liberado, o trecho ativo some e a execução permanece em memória para revisão/salvamento.
9. **Salvar tentativa**: salve a tentativa e confirme que o histórico mostra o trecho associado,
   que nada foi salvo automaticamente e que as tentativas anteriores não foram sobrescritas.
10. **Feedback contextual**: cante com cobertura suficiente e outra vez com cobertura baixa;
    confirme resumo objetivo, até três pontos a observar, aviso de dados insuficientes quando for
    o caso, vibrato não penalizado e nenhuma oitava corrigida.
11. **Evolução no trecho**: salve ao menos duas tentativas no mesmo trecho e abra **Evolução neste
    trecho**; confirme faixas descritivas, cobertura insuficiente sinalizada, ordem cronológica e
    ausência de ranking, medalha, pontuação, percentual único ou “melhor tentativa”.
12. **Trechos misturados e troca de referência**: pratique dois trechos diferentes na mesma
    execução e confirme o aviso de que não haverá associação; troque de referência e confirme que
    prática, repetição, microfone e recursos de áudio foram encerrados e limpos.
13. **Falhas e limites**: pare o backend e confirme os estados de falha ao carregar evolução e ao
    salvar; confirme que o áudio do microfone não aparece em `backend/data`, que o controle de
    velocidade está ausente e documentado e que `test/Radiohead - Creep (Vocals Only).wav` não foi
    versionado.

## 16. Refinamento da prática vocal do Marco 2.13

> **Estado.** Implementado e coberto por testes automatizados; a validação manual física continua
> **pendente**. O Marco 2.13 refina a prática do Marco 2.12 sem criar página, piano roll, painel ou
> transporte paralelo: navegação de ocorrências, atalhos, estados, feedback ao vivo e transição para
> revisão/salvamento continuam dentro do editor e dos controles existentes.

### 16.1 Ocorrências e navegação

`practiceNavigation.ts` deriva ocorrências diretamente dos estados de `NoteEvaluation` produzidos
por `evaluateExecutionRegion` no Marco 2.11, sem segundo motor de avaliação. Cada ocorrência guarda
a nota, a categoria, o intervalo `[início, fim)`, o rótulo e o tom visual já usados no diagnóstico.

| Categoria | Origem no Marco 2.11 |
| --- | --- |
| `octave` | `status: octave`, `octave_above`/`octave_below`, oitava inconsistente ou diferença de oitava |
| `pitch` | `different_note`, `different_pitch` |
| `coverage` | `omitted`/`no_pitch` |
| `extra` | `status: extra` |
| `confidence` | ambígua, não avaliável, baixa confiança, amostras insuficientes, cobertura parcial ou lacuna |
| `stability` | pitch instável ou mudança abrupta acima do limiar |
| `rhythm` | início fora da tolerância ou nota interrompida |
| `duration` | duração diferente da referência |

Notas correspondentes apenas por estarem acima/abaixo do centro **não** viram ocorrência; vibrato
também não é tratado como erro. As ocorrências são cronológicas, sem ranking. A navegação é
circular (`[` e `]` ou botões no painel), destaca a região no piano roll, move o viewport quando a
ocorrência está fora da janela, seleciona a nota correspondente e permite iniciar a prática
exatamente naquele intervalo. Selecionar manualmente uma nota, arrastar na grade, limpar a seleção
ou revisar a execução inteira descarta a ocorrência diagnóstica ativa. A prática iniciada pela
ocorrência mantém a associação ao trecho para salvamento, como no Marco 2.12.

### 16.2 Feedback ao vivo

- Durante a reprodução, as avaliações usam uma versão **amostrada** da captura a cada ~700 ms
  (`useThrottledTakeVersion`), em vez de recalcular a cada publicação do playhead. Ao pausar ou
  encerrar, a versão exata é aplicada imediatamente.
- A navegação de ocorrências é recalculada apenas fora da reprodução (`playing`/`draining`), para
  não executar avaliação pesada no caminho do playhead. Com a reprodução ativa, o painel pede pausa
  antes de atualizar as ocorrências.
- `practiceFeedbackAvailability` usa o mesmo critério do Marco 2.12: sem captura (`none`), dados
  insuficientes (`limited`) quando não há referência, notas de referência, cobertura mínima ou nota
  confiável, e `available` caso contrário. O limite de cobertura vem de
  `evaluation.thresholds.minCoverageRatio`, mantendo o critério do Marco 2.11.
- O retorno prioriza o trecho: cobertura, desvio, distribuição, início, duração, estabilidade,
  contagens e até três pontos a observar. Continua sem pontuação, percentual único, ranking ou
  correção automática de oitava.

### 16.3 Atalhos

| Tecla | Ação | Disponível quando |
| --- | --- | --- |
| `P` | iniciar ou reiniciar a prática do trecho | existe trecho configurado |
| `Espaço` | pausar/retomar | a prática está ativa |
| `R` | reiniciar o trecho | prática ativa e trecho configurado |
| `E` | encerrar a prática | prática ativa |
| `[` / `]` | ocorrência anterior/próxima | há ocorrências |
| `A` | alternar repetição automática | existe trecho configurado |

Os atalhos são exibidos como `<kbd>` junto aos controles correspondentes. São ignorados em `input`,
`textarea`, `select`, `option`, `contenteditable` e papéis editáveis, com `Ctrl`/`Alt`/`Meta` ou em
repetição de tecla. `Espaço` não é capturado quando o foco está em botão, link, checkbox, rádio,
switch, aba, item de menu ou `summary`, preservando a ativação nativa. Os handlers usam as mesmas
funções dos botões (`startPractice`, `endPractice`, `navigateOccurrence`, repetição), sem novo
transporte e sem alterar o ciclo de vida do Marco 2.12.

### 16.4 Estados visíveis

`practiceStatus.ts` + `PracticeStatusBar.tsx` exibem uma faixa compacta acima do piano roll, sem
substituir o transporte nem o painel lateral:

- visualizando a referência;
- prática configurada, aguardando início;
- praticando com a referência tocando, preparando ou pausada;
- microfone ativando, ativo em tempo real, sem sinal ou liberado;
- passagem concluída ou quantidade de passagens capturadas;
- finalizando a passagem (`draining`);
- execução em revisão (com “prática encerrada” apenas quando houve prática de trecho);
- diagnóstico disponível ou dados insuficientes.

A faixa mantém a identidade visual e a trajetória ciano/turquesa; os chips usam os mesmos tokens de
cor do editor. O detalhe do trecho ativo/revisado aparece em texto curto abaixo dos chips.

### 16.5 Transição para revisão, salvamento e descarte

- O fim da prática preserva a execução em memória, limpa o trecho ativo, libera o microfone e
  mantém a associação ao trecho para o salvamento explícito.
- A revisão continua no piano roll existente; salvar é sempre uma ação explícita e idempotente, com
  `practice_start_seconds`/`practice_end_seconds` da migration 4. Nada é salvo automaticamente.
- Descartar, iniciar nova execução ou limpar a captura removem também a associação ao trecho e o
  estado de revisão. A troca de referência desmonta a sessão e libera microfone e áudio.
- Execuções antigas, sem trecho ou com trechos misturados, continuam compatíveis e aparecem sem
  associação; nenhuma persistência foi alterada neste marco.

### 16.6 Desempenho e limpeza

Captura, reprodução, avaliação e apresentação continuam separadas. As ocorrências são um recorte
puro da avaliação existente; o feedback ao vivo é limitado a ~0,8 s; a navegação não avalia durante
a reprodução; e nenhum recurso novo fica aberto ao encerrar a prática, descartar a execução ou
trocar a referência. Não foram adicionadas dependências.

### 16.7 Limitações conhecidas

- A validação manual física dos Marcos 2.9–2.14 permanece pendente; a auditoria integrada do Marco 2.14 está em [17-auditoria-integrada.md](17-auditoria-integrada.md).
- As ocorrências não são atualizadas em tempo real durante a reprodução; é preciso pausar.
- A classificação de ocorrência herda os limiares e a cobertura do Marco 2.11; não há novo critério
  musical.
- O feedback ao vivo pode atrasar até ~0,8 s em relação à captura, por decisão de desempenho.
- A velocidade permanece 1,0× e o trecho continua sendo uma janela temporal, sem edição de notas.

### 16.8 Testes automatizados

- `frontend/tests/practiceNavigation.test.mjs`: categorias derivadas dos estados de 2.11
  (afinação, oitava, ritmo, duração, estabilidade, confiança, cobertura e adicional), exclusão de
  notas correspondentes e vibrato, navegação circular, região da ocorrência, contagens,
  disponibilidade do feedback e conversão de ocorrência em trecho praticável.
- `frontend/tests/practiceShortcuts.test.mjs`: mapeamento de teclas, disponibilidade por contexto,
  bloqueio em campos editáveis, controles de ativação nativa, modificadores e repetição.
- `frontend/tests/practiceStatus.test.mjs`: estados de visualização, configuração, reprodução,
  pausa, microfone, passagem, revisão, diagnóstico disponível/insuficiente e revisão sem prática.
- `frontend/tests/songTransport.test.mjs` e `frontend/tests/songReview.test.mjs`: reprodução limitada,
  pausa/retomada, reinício, encerramento, repetição, associação ao trecho, descarte, nova execução,
  limpeza e compatibilidade com takes antigos.
- Os testes dos Marcos 2.9–2.12 foram mantidos e continuam executando.

### 16.9 Verificação manual do Marco 2.13

> **Não executada neste ambiente.** Exige microfone e fones físicos e o arquivo local
> `test/Radiohead - Creep (Vocals Only).wav`. O marco permanece **implementado, mas não declarado
> concluído** até a execução deste roteiro.

Pré-requisitos: backend e frontend em execução, referência importada de
`test/Radiohead - Creep (Vocals Only).wav` com notas analisadas, microfone e fones conectados.

1. **Navegação**: depois de uma execução com notas fora da tolerância, use `]`, `[` e os botões do
   painel; confirme o destaque no piano roll, o deslocamento do viewport e o contador “n de total”.
2. **Posicionamento**: selecione uma ocorrência distante e confirme que o playhead/seleção fica na
   região correta, com a nota correspondente destacada.
3. **Prática pela ocorrência**: use **Praticar esta região**; confirme que a reprodução começa no
   início da ocorrência e termina no fim dela, mantendo o mesmo piano roll e transporte.
4. **Ocorrência sem erro**: execute um trecho afinado dentro da tolerância (inclusive levemente
   acima/abaixo e com vibrato) e confirme que ele não aparece como ocorrência.
5. **Atalhos**: use `P`, `Espaço`, `R`, `E`, `[`, `]` e `A`; confirme que cada um executa a mesma
   ação do botão correspondente e que os `<kbd>` aparecem junto aos controles.
6. **Conflitos**: digite em um campo de texto, alterne um checkbox com `Espaço`, use `Ctrl`/`Meta` e
   mantenha uma tecla pressionada; confirme que os atalhos não interferem.
7. **Pausa/retomada**: pause e retome por `Espaço` e pelo transporte; confirme que prática, trecho e
   captura permanecem sincronizados e que o diagnóstico ao vivo estabiliza após ~0,8 s.
8. **Reinício e encerramento**: reinicie por `R`/botão e encerre por `E`/botão; confirme que o
   reinício preserva o trecho e que o encerramento para o áudio, libera o microfone e mantém a
   execução em memória.
9. **Repetição automática**: alterne por `A`, cante duas voltas e confirme passagens separadas, sem
   ligar o fim ao início nem misturar timestamps.
10. **Feedback ao vivo**: durante a reprodução, confirme que o retorno acompanha a prática sem
    recarregar o piano roll e que, com cobertura baixa, aparece **Dados insuficientes** em vez de
    diagnóstico definitivo.
11. **Revisão e salvamento**: encerre, confirme o estado “execução em revisão”, salve explicitamente
    e verifique no histórico o trecho associado; nada deve ser salvo sem a ação.
12. **Descarte e nova execução**: descarte a execução e inicie outra; confirme que associação,
    trecho e estado de revisão foram limpos e que nenhuma tentativa anterior foi sobrescrita.
13. **Troca de referência e limpeza**: troque de referência durante ou depois da prática e confirme
    que microfone, contexto de áudio, repetição e seleção diagnóstica foram encerrados; confirme
    também que execuções antigas abrem normalmente e que o WAV de teste não foi versionado.

## 17. Marco 2.14 — Auditoria integrada e complemento do roteiro físico

A auditoria técnica e funcional integrada (integridade de notas/trajetórias, transações e migrações,
idempotência, concorrência, recursos de captura/áudio, estados/erros, API/arquivos/segurança e
desempenho) está documentada em [17-auditoria-integrada.md](17-auditoria-integrada.md), com a
listagem de problemas corrigidos, limitações remanescentes, testes automatizados e o roteiro manual.

**Separação explícita:** os testes automatizados do Marco 2.14 validam os fluxos de software e a
compatibilidade com bancos legados; a validação física dos Marcos 2.9–2.14 (especialmente com o
Creep local, microfone e fones confiáveis) continua **pendente** e deve seguir o roteiro de
`17-auditoria-integrada.md#176-roteiro-manual-pendente-físico`, complementando os roteiros de
2.12 e 2.13 acima. O WAV local de teste não é versionado.
