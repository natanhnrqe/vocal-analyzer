# Exportação MIDI

O laboratório exporta as notas segmentadas de uma análise como um arquivo MIDI padrão.
A exportação representa a sequência temporal das notas, não a curva contínua de pitch, e
não reenvia o áudio: o frontend já possui os eventos produzidos pela segmentação.

Este documento cobre o motor, o endpoint e o comportamento da interface. A segmentação
continua descrita em [08-processamento-de-audio.md](08-processamento-de-audio.md).

## Escopo

Incluído:

- uma única track com as notas da voz analisada;
- Note On e Note Off com o número MIDI detectado;
- timing e duração preservados dentro da resolução do arquivo;
- metadados básicos de track e tempo.

Fora do escopo:

- quantização para compassos, grade ou subdivisão;
- escolha de escala, tonalidade ou correção de pitch;
- múltiplas tracks, acompanhamento ou separação de fontes;
- edição manual de notas e persistência/catálogo.

## Fluxo

1. O usuário analisa um áudio no laboratório. O backend devolve `notes` segmentadas.
2. Se houver ao menos uma nota, o painel de resultados exibe **Exportar MIDI**.
3. O frontend envia as notas em JSON para `POST /analysis/midi`.
4. O serviço valida os eventos, gera o arquivo em memória e devolve `audio/midi`.
5. O navegador baixa o `.mid` com o nome derivado do áudio original.

Nenhum arquivo temporário é gravado no servidor e o áudio não é reenviado.

## Motor

O módulo puro é `backend/app/audio_engine/midi_export.py` e usa `mido` 1.3.3.

### Conversão de segundos para ticks

A configuração padrão é:

| Parâmetro | Padrão | Papel |
| --- | --- | --- |
| `ticks_per_beat` | 480 | Divisão MIDI do arquivo (1–32767). |
| `tempo_bpm` | 120 | Tempo gravado como metadado `set_tempo`. |
| `velocity` | 90 | Intensidade fixa das notas. |

A taxa de conversão é:

```text
ticks_por_segundo = ticks_per_beat × tempo_bpm / 60
```

Com os padrões, o arquivo tem **960 ticks por segundo**, ou aproximadamente **1,04 ms**
de resolução. Cada fronteira é arredondada para o tick mais próximo. Se o arredondamento
colapsar uma nota, ela recebe ao menos um tick de duração para continuar audível.

Não há quantização: uma nota que começa em 0,333 s permanece próxima desse instante, sem
ser movida para um compasso ou subdivisão.

### Eventos e ordenação

Cada nota gera um Note On no início e um Note Off no fim. Os eventos são ordenados por
tick; no mesmo tick, Note Off vem antes de Note On. Isso permite repetir a mesma nota sem
que o fim da anterior corte o começo da próxima.

### Notas simultâneas e sobrepostas

- Notas simultâneas de números MIDI diferentes são preservadas como acordes.
- Duas notas do mesmo número MIDI no mesmo tick são reduzidas à mais longa.
- Se uma nota do mesmo número MIDI começa antes do fim da anterior, a anterior é
  encurtada até o início da seguinte. Um Note Off não pode encerrar a nota nova, e essa é
  a representação mais fiel possível em um único canal MIDI.
- Números MIDI fora de 0–127, timestamps não finitos, início negativo e duração zero ou
  negativa são rejeitados.

## API

`POST /analysis/midi`

Corpo:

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

- `notes` usa o mesmo contrato de `NoteEventModel`; a lista precisa ter ao menos uma nota
  e no máximo 10.000.
- `filename` é opcional. O serviço remove diretórios, normaliza acentos para ASCII e
  limita o tamanho. Sem nome, usa `vocal-analyzer.mid`.
- A resposta tem `Content-Type: audio/midi`, `Content-Disposition: attachment` e
  `Cache-Control: no-store`.

Exemplo:

```powershell
curl.exe --fail-with-body -H "Content-Type: application/json" --data-binary "@notas.json" "http://localhost:8000/analysis/midi" --output voz.mid
```

### Erros

| Código | Situação |
| --- | --- |
| `validation_error` | Corpo inválido, lista vazia, nota inconsistente ou MIDI fora de 0–127. |
| `invalid_midi_export` | Falha de validação do exportador, como duração inválida ou excesso de notas. |

As mensagens seguem o envelope padrão da API e não expõem stack traces.

## Frontend

- O botão aparece apenas quando `analysis.notes` não está vazio.
- Durante a requisição, o botão fica desabilitado e mostra **Exportando MIDI…**.
- O download usa um Blob e revoga a URL temporária depois do clique.
- O nome vem de `Content-Disposition`; se o cabeçalho faltar, usa `vocal-analyzer.mid`.
- Erros da API são exibidos no painel de resultados.

O serviço `src/services/api/midi.ts` envia apenas as notas em snake_case, sem o áudio. O
cliente HTTP separa `apiRequest` (JSON) de `apiDownload` (binário).

## Limitações

- A resolução temporal é finita: 960 ticks por segundo nos padrões. Eventos mais próximos
  que ~1 ms podem compartilhar o mesmo tick.
- Um arquivo MIDI não representa duas instâncias simultâneas do mesmo pitch em um canal;
  a sobreposição é resolvida encurtando a nota anterior.
- O velocity é fixo; a confiança da segmentação não é convertida em dinâmica.
- O arquivo tem uma única track e não inclui letra, articulação ou pedal.
- A exportação não altera a análise original nem o áudio.

## Testes

- `backend/tests/test_midi_export.py`: nota única, notas consecutivas, oitavas, acordes,
  sobreposição e repetição do mesmo MIDI, durações, offset inicial, timing, metadados,
  MIDI inválido, duração inválida, lista vazia, arquivo relido com `mido` e nomes seguros.
- `backend/tests/test_midi_api.py`: download, MIME, `Content-Disposition`, nome padrão,
  sanitização, lista vazia, MIDI fora da faixa, duração zero e campos desconhecidos.
- `frontend/tests/midi.test.mjs`: habilitação por notas, rótulo de carregamento,
  `Content-Disposition`, envio em snake_case, nome padrão, erros da API e download.
