# 07 — Modelo de dados

> **Parcialmente implementado.** Os Marcos 2.1–2.5 implementaram o modelo e o SQLite da
> **biblioteca de músicas de referência**, incluindo importação de MIDI, extração de
> melodia, revisão de notas e comparação de execuções (ver
> [16-biblioteca-de-referencias.md](16-biblioteca-de-referencias.md)). As demais
> entidades deste documento (usuários, projetos, análises e edições) continuam como
> proposta para os próximos marcos.

## 1. Princípios

- **Persistência tardia:** o modelo só será implementado quando houver necessidade real
  (projetos salvos, catálogo, usuários).
- **Identificadores opacos:** UUID (v4 ou v7) em vez de inteiros sequenciais expostos.
- **Tempo em UTC:** todos os timestamps em UTC, convertidos na apresentação.
- **Áudio fora do banco:** arquivos binários ficam em armazenamento de objetos ou
  filesystem; o banco guarda metadados e caminhos/chaves.
- **Análise versionada:** cada análise registra algoritmo e parâmetros para ser
  reproduzível.
- **Exclusão explícita:** áudio pode ter retenção e remoção definidas (privacidade).

### 1.1 Modelo implementado nos Marcos 2.1–2.5

A biblioteca usa SQLite local (ADR-012), com quatro tabelas e domínio puro:

| Tabela | Papel |
| --- | --- |
| `reference_tracks` | Metadados da música, estado de processamento e versão de schema. |
| `reference_audio` | Metadados do arquivo; o binário fica no filesystem. |
| `reference_note_sequences` | Cabeçalho da sequência esperada (origem, método, validação). |
| `reference_notes` | Eventos de nota, preservando repetições e vozes. |

O binário é gravado em `data/reference_audio/<id>/audio.<formato>` e referenciado por
`storage_key`; nunca é armazenado no SQLite. As notas usam intervalo
`[start_seconds, end_seconds)`, confiança 0–1 e origem por evento. A ordem é preservada
por uma coluna `position` e por ordenação estável no domínio. Nesta etapa não há
usuários, projetos, análises de execução nem edições.

A evolução do schema é controlada por `schema_migrations`; cada referência também grava
`schema_version` para permitir conversões futuras. Detalhes completos, endpoints e
limitações estão no documento 16.

**Comparação sem persistência (Marco 2.5).** O resultado de `POST /references/{id}/compare`
é calculado em memória e devolvido ao cliente: não há tabela de execuções, tentativas ou
pontuações, e o áudio enviado é descartado após a análise. As estruturas
`ComparableNote`, `NoteAssessment` e `ComparisonResult` são dataclasses do motor, não
entidades de banco. Persistir execuções é um passo futuro e exigirá novas tabelas, uma
decisão de retenção do áudio da voz e uma estratégia de histórico.

## 2. Diagrama de entidades propostas

```mermaid
erDiagram
    USER ||--o{ AUDIO_PROJECT : possui
    AUDIO_PROJECT ||--o{ AUDIO_FILE : contem
    AUDIO_FILE ||--o{ ANALYSIS : recebe
    ANALYSIS ||--o{ DETECTED_NOTE : produz
    SONG ||--o{ VOCAL_TRACK : possui
    VOCAL_TRACK ||--o{ DETECTED_NOTE : referencia
    AUDIO_PROJECT }o--o| SONG : "pode referenciar"

    USER {
        uuid id PK
        string email
        string display_name
        datetime created_at
    }
    AUDIO_PROJECT {
        uuid id PK
        uuid user_id FK
        uuid song_id FK
        string name
        string key_signature
        datetime created_at
        datetime updated_at
    }
    AUDIO_FILE {
        uuid id PK
        uuid project_id FK
        string original_name
        string storage_key
        string format
        int sample_rate
        int channels
        float duration_seconds
        int size_bytes
        string checksum
        datetime created_at
    }
    ANALYSIS {
        uuid id PK
        uuid audio_file_id FK
        string algorithm
        string algorithm_version
        json parameters
        string status
        float confidence
        datetime created_at
        datetime completed_at
    }
    DETECTED_NOTE {
        uuid id PK
        uuid analysis_id FK
        uuid vocal_track_id FK
        int midi_note
        float start_seconds
        float end_seconds
        float mean_frequency_hz
        float cents_offset
        float confidence
    }
    SONG {
        uuid id PK
        string title
        string artist
        int duration_seconds
        string default_key
        string license
    }
    VOCAL_TRACK {
        uuid id PK
        uuid song_id FK
        string storage_key
        int octave_shift
        string source
    }
```

> `DETECTED_NOTE` referencia `ANALYSIS` (notas de uma execução do usuário) ou
> `VOCAL_TRACK` (notas de uma referência). No banco, isso pode ser modelado com duas
> tabelas (`AnalysisNote` e `ReferenceNote`) ou com uma tabela e uma restrição de
> exclusividade. A decisão fica para o momento da implementação.

## 3. Entidades

### 3.1 User — futuro (Marco 2+)

| Campo | Tipo | Observação |
| --- | --- | --- |
| `id` | UUID | Chave primária. |
| `email` | string único | Autenticação. |
| `display_name` | string | Nome exibido. |
| `created_at` | datetime UTC | Criação. |

**Pertence a:** funcionalidade futura. Na fase 0 não há autenticação. Um modo anônimo
(local) pode existir antes de contas.

### 3.2 AudioProject

Agrupa arquivos, análises e edições de um trabalho.

| Campo | Tipo | Observação |
| --- | --- | --- |
| `id` | UUID | Chave primária. |
| `user_id` | UUID? | Nulo enquanto não houver contas. |
| `song_id` | UUID? | Preenchido no Marco 2. |
| `name` | string | Nome do projeto. |
| `key_signature` | string? | Tonalidade escolhida. |
| `created_at` / `updated_at` | datetime UTC | Auditoria. |

**Pertence a:** Marco 1 (estrutura mínima), Marco 2 (vínculo com música).

### 3.3 AudioFile

Representa o áudio original gravado ou importado. O binário **não** fica no banco.

| Campo | Tipo | Observação |
| --- | --- | --- |
| `id` | UUID | Chave primária. |
| `project_id` | UUID | Dono do arquivo. |
| `original_name` | string | Nome informado pelo usuário (apenas exibição). |
| `storage_key` | string | Caminho/chave gerado pelo servidor. |
| `format` | string | `wav`, `mp3`... |
| `sample_rate` | int | Hz. |
| `channels` | int | 1 = mono, 2 = estéreo. |
| `duration_seconds` | float | Duração. |
| `size_bytes` | int | Tamanho. |
| `checksum` | string | SHA-256 para integridade/deduplicação. |
| `created_at` | datetime UTC | Upload/gravação. |

**Pertence a:** Marco 1.

### 3.4 Analysis

Uma execução do pipeline sobre um arquivo.

| Campo | Tipo | Observação |
| --- | --- | --- |
| `id` | UUID | Chave primária. |
| `audio_file_id` | UUID | Arquivo analisado. |
| `algorithm` | string | Ex.: `pyin`, `crepe`. |
| `algorithm_version` | string | Versão da lib/modelo. |
| `parameters` | JSON | `fmin`, `fmax`, `hop_length`, limiares. |
| `status` | enum | `pending`, `running`, `completed`, `failed`, `cancelled`. |
| `confidence` | float? | Confiança agregada (definição a validar). |
| `created_at` / `completed_at` | datetime UTC | Ciclo de vida. |

**Pertence a:** Marco 1 (análise), Marco 2 (comparações podem referenciar análises).

### 3.5 DetectedNote

Evento musical detectado.

| Campo | Tipo | Observação |
| --- | --- | --- |
| `id` | UUID | Chave primária. |
| `analysis_id` | UUID? | Nota de uma execução. |
| `vocal_track_id` | UUID? | Nota de uma referência. |
| `midi_note` | int | 0–127; oitava derivada. |
| `start_seconds` | float | Início relativo ao áudio. |
| `end_seconds` | float | Fim; deve ser maior que o início. |
| `mean_frequency_hz` | float | Frequência média da nota. |
| `cents_offset` | float | Desvio médio em relação à nota temperada. |
| `confidence` | float | 0–1, conforme algoritmo. |

Restrições previstas:

- `end_seconds > start_seconds`.
- `midi_note` entre 0 e 127.
- Exatamente uma origem (`analysis_id` ou `vocal_track_id`).

**Pertence a:** Marco 1 (detecção) e Marco 2 (referências).

### 3.6 Song — Marco 2

| Campo | Tipo | Observação |
| --- | --- | --- |
| `id` | UUID | Chave primária. |
| `title` | string | Título. |
| `artist` | string? | Artista/compositor. |
| `duration_seconds` | int | Duração de referência. |
| `default_key` | string | Tonalidade original. |
| `license` | string | Licença/uso permitido. |

**Pertence a:** funcionalidade futura (Marco 2). Depende de curadoria e direitos autorais.

### 3.7 VocalTrack — Marco 2

| Campo | Tipo | Observação |
| --- | --- | --- |
| `id` | UUID | Chave primária. |
| `song_id` | UUID | Música de origem. |
| `storage_key` | string | Áudio da faixa vocal. |
| `octave_shift` | int | Ajuste de tonalidade aplicado. |
| `source` | enum | `pre_analyzed`, `demucs`, `manual`. |

**Pertence a:** funcionalidade futura (Marco 2). A primeira versão usa `pre_analyzed`.

## 4. Relacionamentos

| Relação | Cardinalidade | Regra |
| --- | --- | --- |
| User → AudioProject | 1:N | Um usuário possui vários projetos (quando houver contas). |
| AudioProject → AudioFile | 1:N | Um projeto contém gravações/importações. |
| AudioFile → Analysis | 1:N | O mesmo áudio pode ser analisado com algoritmos diferentes. |
| Analysis → DetectedNote | 1:N | Uma análise produz várias notas. |
| Song → VocalTrack | 1:N | Uma música pode ter versões/tonalidades diferentes. |
| VocalTrack → DetectedNote | 1:N | Referência possui notas anotadas. |
| AudioProject → Song | N:1 opcional | Projeto de prática vinculado a uma música. |

## 5. Propriedade por marco

| Entidade | Fase 0 | Marco 1 | Marco 2 | Marco 3 |
| --- | --- | --- | --- | --- |
| User | — | — | Implementar | Evoluir |
| AudioProject | — | Estrutura mínima | Vínculo com Song | Edições |
| AudioFile | — | Implementar | Reutilizar | Reutilizar |
| Analysis | — | Implementar | Reutilizar | Reutilizar |
| DetectedNote | — | Implementar | Notas de referência | Notas editadas |
| Song | — | — | Implementar | Reutilizar |
| VocalTrack | — | — | Implementar | Reutilizar |

Nos Marcos 2.1–2.3, `Song`/`VocalTrack` foram materializados como `ReferenceTrack` +
`ReferenceAudio` + sequência de notas, sem separar a faixa vocal nem exigir curadoria de
licença. Importação de MIDI e extração automática preenchem a sequência; a revisão manual
altera notas e o estado de validação. A separação em `VocalTrack` (Demucs/faixa isolada)
continua futura.

## 6. Decisões pendentes

1. **Banco:** SQLite local para a biblioteca (ADR-012), com SQL puro e migrações próprias.
   PostgreSQL continua como opção se houver multiusuário/servidor remoto; não há ORM nem
   Alembic nesta fase.
2. **Armazenamento de áudio:** filesystem local no protótipo; object storage (S3
   compatível) em produção.
3. **Versionamento de análise:** guardar parâmetros completos em JSON para reprocessar.
4. **Notas de referência vs. notas de usuário:** tabelas separadas ou uma tabela com
   restrição de exclusividade.
5. **Edições do Marco 3:** persistir como eventos (pitch alvo, intensidade, duração) ou
   como novo áudio renderizado. Provavelmente ambos: projeto editável + render final.
6. **Exclusão e retenção:** definir TTL para áudios enviados e política de exclusão
   solicitada pelo usuário.

## 7. Índices previstos

- `audio_file(project_id)`.
- `analysis(audio_file_id, created_at)`.
- `detected_note(analysis_id, start_seconds)`.
- `detected_note(vocal_track_id, start_seconds)`.
- `song(title)`.
- `user(email)` único.

Os índices da biblioteca (`reference_tracks`, `reference_audio`, sequência,
`reference_notes(track_id, start_seconds)`) já existem na migração 1. A migração 2
acrescenta `reference_pitch_trajectories`, `reference_pitch_samples` e o índice
`reference_pitch_samples(track_id, time_seconds)` para o contorno vocal. Os demais continuam
previstos; usuários, projetos e análises ainda não foram implementados.
