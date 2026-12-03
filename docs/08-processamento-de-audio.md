# 08 — Processamento de áudio

Este documento explica os fundamentos que orientam o motor de análise. Ele não descreve
uma implementação concluída: o Marco 1 é responsável por transformar estas decisões em
código e por validar as metas com medições.

## 1. Fundamentos

### 1.1 O que é frequência fundamental (F0)

Uma nota cantada é produzida pela vibração das pregas vocais. Essa vibração se repete a
uma taxa — a **frequência fundamental (F0)**, medida em hertz (Hz). F0 é a taxa de
repetição do ciclo glotal e corresponde à altura percebida da voz.

Uma voz de 220 Hz tem F0 de 220 Hz e soa como A3. A mesma voz pode produzir 440 Hz (A4),
o dobro da frequência, uma oitava acima.

F0 **não** é a frequência mais forte do espectro. Em vozes e instrumentos, a energia pode
estar concentrada em harmônicos, e não na fundamental. Confundir um harmônico com a
fundamental é a origem clássica dos erros de oitava.

### 1.2 Harmônicos e série harmônica

Um sinal periódico pode ser decomposto em uma soma de senoides cujas frequências são
múltiplos inteiros da F0:

```
f_n = n × F0,  n = 1, 2, 3, ...
```

Para F0 = 220 Hz: 220, 440, 660, 880, 1100... O primeiro harmônico (n = 1) é a própria
fundamental. O segundo (n = 2) está uma oitava acima; o terceiro, uma quinta acima da
oitava; e assim por diante.

Consequências práticas:

- O espectro de uma voz contém energia em várias alturas simultâneas.
- Um estimador ingênuo pode escolher 440 Hz quando a voz canta 220 Hz.
- Filtros e janelas alteram a energia relativa entre fundamental e harmônicos.

### 1.3 Pitch não é frequência

**Pitch** é a percepção humana de altura. F0 é uma medida física correlata, mas a relação
não é perfeitamente linear: intensidade, timbre e contexto musical influenciam a
percepção. Para este projeto, tratamos pitch como F0 medida e convertida para a escala
musical, reconhecendo essa aproximação.

### 1.4 Espectro, formantes e timbre

Além dos harmônicos, a voz tem **formantes** — picos de ressonância do trato vocal que
definem vogais e timbre. Formantes não são harmônicos e não devem ser interpretados como
notas. Um estimador de pitch precisa ignorar a estrutura de formantes e rastrear a
periodicidade do sinal.

## 2. De frequência para nota musical

### 2.1 Afinação temperada

O sistema usa a afinação temperada de 12 semitons por oitava, com A4 = 440 Hz. A
conversão para MIDI contínuo é:

```
midi = 69 + 12 × log2(f / 440)
```

E o caminho inverso:

```
f = 440 × 2^((midi − 69) / 12)
```

O valor MIDI pode ser fracionário. A parte inteira identifica a nota; a fracionária indica
o desvio.

### 2.2 Nome, oitava e cents

Para um MIDI contínuo `m`:

```
nota_inteira = round(m)
desvio_cents = (m − nota_inteira) × 100
nome = NOMES[nota_inteira mod 12]
oitava = floor(nota_inteira / 12) − 1
```

Exemplos:

| Frequência | MIDI | Nota | Oitava | Cents |
| --- | --- | --- | --- | --- |
| 261,63 Hz | 60,00 | C | 4 | 0 |
| 440,00 Hz | 69,00 | A | 4 | 0 |
| 441,20 Hz | 69,05 | A | 4 | +4,7 |
| 880,00 Hz | 81,00 | A | 5 | 0 |

A convenção `MIDI 60 = C4` (dó central) é a usada pelo projeto e pela implementação em
`backend/app/audio_engine/notes.py`.

### 2.3 Por que cents

Comparar frequências em Hz é enganoso: 10 Hz de erro em 100 Hz é quase dois semitons;
10 Hz em 1000 Hz é menos de um sexto de semitom. Cents normalizam a diferença:

```
cents = 1200 × log2(f_medida / f_referencia)
```

Uma tolerância de ±50 cents corresponde a meio semitom — o limite típico entre "afinado"
e "desafinado" para fins didáticos. O valor final do treinador será configurável e
validado.

## 3. Identificação de oitava e erros de oitava

### 3.1 Como o erro acontece

| Causa | Efeito |
| --- | --- |
| Fundamental fraca | O estimador escolhe o 2º harmônico (uma oitava acima). |
| Sinal com subharmônico/período dobrado | O estimador escolhe metade da F0 (uma oitava abaixo). |
| Janela curta demais | Resolução insuficiente em frequências graves. |
| Ruído ou crepitação | Picos espúrios de periodicidade. |
| Transição entre notas | F0 ambígua entre duas alturas. |
| Voz muito aguda | Faixa de busca limitada força a escolha errada. |

Um erro de oitava é particularmente grave no produto: o usuário vê a nota "certa" na
oitava errada e recebe feedback incorreto.

### 3.2 Estratégias de mitigação

1. **Faixa de F0 adequada ao perfil vocal.** Padrão inicial de 65 Hz (C2) a 1000 Hz (B5),
   configurável. Faixas muito largas aumentam a ambiguidade.
2. **Múltiplos candidatos, não um único pico.** YIN e pYIN produzem candidatos com
   probabilidade; escolher apenas o máximo é frágil.
3. **Suporte harmônico.** Verificar se o candidato tem energia consistente em 2f, 3f e
   4f. A fundamental verdadeira costuma explicar melhor o espectro inteiro.
4. **Consistência temporal.** Aplicar filtro de mediana e/ou modelo de estados (HMM) para
   evitar saltos de oitava isolados.
5. **Comparação entre estimadores.** Em avaliação, comparar YIN, pYIN e CREPE; usar
   consenso ou um estimador como validador do outro.
6. **Pós-processamento musical.** Detectar saltos de exatamente ±12 semitons entre
   quadros vizinhos e tratar como suspeita, não como mudança real, a menos que sustentada.
7. **Métrica explícita.** Medir a taxa de erro de oitava separadamente da acurácia geral.

> Nenhuma dessas estratégias está implementada ainda. Elas formam o plano de trabalho do
> Marco 1 e devem ser validadas com dados, não assumidas como corretas.

## 4. Detecção de pitch

### 4.1 Enquadramento do sinal

O áudio é dividido em quadros curtos (frames) com sobreposição:

- **frame_length:** número de amostras por quadro.
- **hop_length:** deslocamento entre quadros consecutivos.
- **janela:** função aplicada ao quadro (Hann, por exemplo) para reduzir vazamento
  espectral.

Quadros muito curtos não resolvem frequências graves; quadros muito longos borram
transições. Os valores iniciais propostos estão na seção 9 e precisam de validação.

### 4.2 YIN

Algoritmo baseado na função de diferença normalizada acumulada. Estima o período do
sinal e escolhe o primeiro vale confiável.

- **Vantagens:** rápido, determinístico, bom em sinais limpos, sem treinamento.
- **Limitações:** sensível a ruído; propenso a erros de oitava; não fornece probabilidade
  calibrada de voz/não voz.

### 4.3 pYIN

Extensão probabilística do YIN. Gera múltiplos candidatos por quadro e usa um modelo
oculto de Markov (HMM) para escolher o contorno mais provável, produzindo também
`voiced_probability`.

- **Vantagens:** contorno mais estável, indicação de voz, menos saltos isolados.
- **Limitações:** mais lento que YIN; ainda pode errar oitava; parâmetros sensíveis.

No ecossistema Python, `librosa.pyin` retorna `f0`, `voiced_flag` e `voiced_prob`.

### 4.4 CREPE

Rede neural convolucional que opera diretamente em quadros de áudio e prevê pitch em
bins de 10 cents, com confiança associada.

- **Vantagens:** robusto em vozes e ruído; boa resolução; confiança útil.
- **Limitações:** exige PyTorch e modelo; custo computacional maior; pode falhar em
  extremos de frequência; requer reamostragem para 16 kHz.

### 4.5 Comparação

| Critério | YIN | pYIN | CREPE |
| --- | --- | --- | --- |
| Tipo | Determinístico | Probabilístico (HMM) | Neural |
| Dependência | NumPy/SciPy | Librosa | PyTorch + modelo |
| Custo | Baixo | Médio | Alto |
| Saída de voz/não voz | Limitada | Sim | Confiança |
| Robustez a ruído | Média | Média | Alta |
| Erros de oitava | Frequentes | Menos frequentes | Possíveis |
| Interpretabilidade | Alta | Média | Baixa |
| Uso previsto | Baseline e comparação | **Padrão inicial** | Alternativa futura |

**Decisão inicial proposta:** usar pYIN como padrão no Marco 1, manter YIN como baseline
de comparação e avaliar CREPE somente se as métricas não atingirem a meta.

## 5. Limitações em vozes humanas

| Fenômeno | Impacto na análise | Estratégia |
| --- | --- | --- |
| **Vibrato** | F0 oscila alguns semitons; uma nota pode virar várias. | Suavizar o contorno e agrupar quadros estáveis; não confundir com mudança de nota. |
| **Transições (portamento/glissando)** | F0 passa por frequências intermediárias. | Detectar estabilidade antes de criar uma nota; tratar transição como fronteira. |
| **Consoantes** | Ruído aperiódico (s, f, ch) sem F0 clara. | VAD e limiar de confiança; ignorar trechos não voiced. |
| **Oclusivas** | Silêncio breve entre sílabas. | Duração mínima e histerese para não partir notas. |
| **Jitter/shimmer** | Variação ciclo a ciclo de frequência/amplitude. | Média em janelas maiores; filtros de mediana. |
| **Voz sussurrada** | Sem periodicidade clara. | Não prometer detecção; informar ausência de pitch. |
| **Dinâmica** | Notas fracas com baixa relação sinal/ruído. | Normalização e limiar adaptativo. |
| **Ressonância/formantes** | Picos que não são harmônicos. | Modelos de periodicidade, não apenas picos espectrais. |
| **Oitava vocal** | Vozes masculinas e femininas em faixas distintas. | Faixa configurável e presets. |
| **Gravidade** | F0 baixa exige janelas longas. | Ajustar `frame_length` para vozes graves. |

## 6. Segmentação de notas

Detectar F0 quadro a quadro não produz notas: produz um contorno. A segmentação agrupa
quadros em eventos musicais.

Etapas implementadas em `backend/app/audio_engine/segmentation.py` (função pura
`segment_notes`, sem dependência de HTTP, Librosa ou UI):

1. **Separação em sequências** — frames não vozeados não geram nota. Silêncio,
   incerteza ou lacuna de captura maior que `max_interruption_seconds` encerra a
   sequência; interrupções curtas são atravessadas.
2. **Suavização** — mediana móvel de `smoothing_seconds` reduz jitter de frame sem
   borrar a transição inteira.
3. **Estabilidade** — uma janela curta de `drift_window_seconds` precisa ter
   deslocamento líquido abaixo de `max_drift_cents_per_second` e dispersão abaixo de
   `max_spread_cents`. A estabilidade também é aceita por uma janela longa interna de
   0,60 s, que cobre um ciclo completo de vibrato lento (1,5–3 Hz); a janela curta
   sozinha interpretaria meio ciclo como mudança real de altura. Vibrato passa; um
   glissando contínuo não vira uma nota estável.
4. **Núcleos e fusão** — trechos estáveis viram núcleos; núcleos próximos no tempo, com
   centros a menos de `note_change_cents`, são fundidos.
5. **Atribuição** — cada frame dentro de um núcleo pertence àquele núcleo; frames de
   transição vão para o núcleo vizinho mais próximo em pitch. A atribuição é local no
   tempo e os frames atribuídos são divididos em trechos contíguos, para que uma nota
   repetida ou uma volta ao mesmo centro não engula as notas intermediárias.
6. **Duração mínima** — notas com menos de `min_note_seconds` (ou
   `min_note_samples` frames contíguos) são descartadas.
7. **Agregação** — a nota usa a mediana das frequências, a média das confianças e
   preserva o contorno em `pitch_curve_hz`.

| Parâmetro | Padrão | Papel |
| --- | --- | --- |
| `min_note_seconds` | 0,12 s | Duração mínima de uma nota musical. |
| `min_note_samples` | 3 | Frames mínimos por nota. |
| `smoothing_seconds` | 0,10 s | Largura da mediana móvel. |
| `drift_window_seconds` | 0,20 s | Janela curta de avaliação de estabilidade. |
| janela de vibrato | 0,60 s | Janela longa interna que cobre vibrato lento; não é parâmetro do contrato. |
| `max_drift_cents_per_second` | 150 | Rejeita glissando contínuo (≥ 2 semitons/s). |
| `max_spread_cents` | 120 | Dispersão máxima do contorno suavizado. |
| `note_change_cents` | 100 | Distância mínima entre centros de nota. |
| `max_interruption_seconds` | 0,06 s | Interrupção curta tolerada sem quebrar a nota; também separa trechos atribuídos não contíguos. |

Os parâmetros efetivos são gravados em `AnalysisResult.algorithm.parameters` com o
prefixo `segmentation_`, permitindo reproduzir o resultado.

No monitor ao vivo, `frontend/src/audio/live/noteSegmentation.ts` espelha o mesmo
algoritmo e os mesmos padrões. A última nota em andamento é marcada como provisória
até que silêncio, incerteza ou troca de pitch confirmem seu fim; o piano roll a desenha
com contorno tracejado. O histórico bruto e a curva contínua nunca são alterados. A
retenção de pitch da apresentação é apenas uma camada visual e não participa da
segmentação. O fluxo completo e as métricas antes/depois estão em
[15-representacao-notas-ao-vivo.md](15-representacao-notas-ao-vivo.md).

## 7. Representação de uma nota musical

Contrato implementado em `backend/app/audio_engine/contracts.py` (`NoteEvent`) e
espelhado em `backend/app/schemas/analysis.py` e `frontend/src/types/analysis.ts`:

```json
{
  "start_seconds": 1.234,
  "end_seconds": 2.01,
  "duration_seconds": 0.776,
  "frequency_hz": 441.2,
  "midi": 69,
  "name": "A",
  "octave": 4,
  "cents": 4.7,
  "confidence": 0.93,
  "pitch_curve_hz": [440.8, 441.2, 441.5]
}
```

| Campo | Significado |
| --- | --- |
| `midi` | Nota temperada mais próxima (0–127). |
| `name` / `octave` | Nome científico derivado do MIDI. |
| `frequency_hz` | Mediana da F0 observada na nota. |
| `cents` | Desvio em relação à nota temperada (−50 a +50). |
| `start_seconds` / `end_seconds` | Posição no áudio original. |
| `duration_seconds` | Duração derivada das fronteiras. |
| `confidence` | Confiança agregada (0–1). |
| `pitch_curve_hz` | Contorno preservado dentro da nota (opcional). |

Invariantes: `0 ≤ midi ≤ 127`, `end_seconds > start_seconds`, `duration_seconds > 0`.
`duration_seconds` é campo derivado: aparece na serialização HTTP, mas é recalculado
na validação para não competir com o contrato de domínio.

## 8. Áudio e MIDI

| Aspecto | Áudio | MIDI |
| --- | --- | --- |
| Conteúdo | Forma de onda (amostras). | Eventos (nota, tempo, intensidade). |
| Tamanho | Grande. | Pequeno. |
| Timbre | Preservado. | Não contém timbre. |
| Edição de pitch | Requer DSP. | Trivial (mudar o número da nota). |
| Uso no produto | Reprodução e análise. | Transcrição e exportação. |

O piano roll exibe o resultado da análise, que é conceitualmente MIDI. O áudio original
permanece separado. Exportar MIDI **não** exporta a voz: exporta a transcrição.

### 8.1 Exportação MIDI implementada

`backend/app/audio_engine/midi_export.py` recebe `NoteEvent` e gera um arquivo MIDI tipo 0
com uma track de voz. A configuração padrão usa `ticks_per_beat=480` e `tempo_bpm=120`,
isto é, 960 ticks por segundo (≈1,04 ms de resolução). Os segundos são convertidos para
ticks com arredondamento apenas na resolução do arquivo; não há quantização para
compassos, escala ou tonalidade, e o número MIDI detectado é preservado.

Eventos no mesmo tick são ordenados com Note Off antes de Note On. Quando duas notas do
mesmo número MIDI se sobrepõem, a anterior é encurtada até o início da seguinte, pois um
Note Off não pode encerrar a nota nova. O endpoint `POST /analysis/midi` recebe as notas já
analisadas (sem reenviar o áudio) e devolve o `.mid` em memória. Detalhes em
[12-exportacao-midi.md](12-exportacao-midi.md).

## 9. Pipeline proposto

```mermaid
flowchart TD
    A["Áudio de entrada<br/>WAV/MP3 ou gravação"] --> B["Decodificação"]
    B --> C["Conversão para mono<br/>e reamostragem"]
    C --> D["Pré-processamento<br/>remove DC, normaliza, filtra"]
    D --> E["Enquadramento<br/>frame + hop"]
    E --> F["Estimação de F0<br/>pYIN (padrão) / YIN / CREPE"]
    F --> G["Filtro de voz<br/>confiança e faixa"]
    G --> H["Suavização temporal<br/>mediana / HMM"]
    H --> I["Correção de oitava<br/>suporte harmônico + consistência"]
    I --> J["Segmentação de notas<br/>histerese + duração mínima"]
    J --> K["Descrição musical<br/>MIDI, nome, oitava, cents"]
    K --> L["Resultado estruturado<br/>+ exportação MIDI"]
```

### Parâmetros implementados no estimador

A configuração padrão vive em `PitchConfig` (`backend/app/audio_engine/pitch.py`) e é
registrada em `AnalysisResult.algorithm.parameters`.

| Parâmetro | Valor padrão | Situação |
| --- | --- | --- |
| Taxa de análise | 22.050 Hz | Definida pelo chamador; o estimador não reamostra. |
| `frame_length` | 2048 amostras | Implementado; validado contra `fmin_hz`. |
| `hop_length` | 256 amostras | Implementado (~11,6 ms a 22,05 kHz). |
| Faixa de F0 | 65–1000 Hz | Implementado; limite superior confiável é ~975 Hz (ver borda de busca). |
| Resolução de pitch | 0,1 semitom | Implementado (`resolution` do pYIN). |
| Downmix | média dos canais | Implementado para entradas `(amostras, canais)`. |
| Suavização | — | Não implementada. |
| Duração mínima de nota | — | Não implementada (sem segmentação). |
| Tolerância de afinação | ±50 cents | Usada apenas nas métricas/contratos. |

Validações de configuração:

- `fmin_hz < fmax_hz`, ambos finitos e positivos.
- `fmax_hz < sample_rate_hz / 2`.
- `frame_length` deve conter pelo menos ~2,5 períodos da menor F0; a 96 kHz, 2048
  amostras são insuficientes para 65 Hz e a chamada é rejeitada.
- `hop_length ≤ frame_length` e `0 < resolution_semitones ≤ 1`.

### Borda de busca em fmax (erro de oitava em notas agudas)

O YIN procura o primeiro mínimo da função de diferença a partir de `sr / fmax`. Quando a
F0 real fica muito próxima desse limite, o mínimo cai na borda da busca e o pYIN escolhe
o dobro do período — a nota sai uma oitava abaixo, com 100% de confiança aparente.

Medições (senoides puras, 22.050 Hz, frame 2048, hop 256):

| `fmax_hz` | 987,77 Hz (B5) | 1046,5 Hz (C6) | Falsos vozeados em ruído |
| --- | --- | --- | --- |
| 1000 | −1200,8 cents (oitava) | −1200,8 cents (oitava) | ~6% dos frames |
| 1100 | −0,8 cents | −0,8 cents | ~10% dos frames |
| 1200 | −0,8 cents | −0,8 cents | ~12% dos frames |

Consequência prática: com o padrão de 1000 Hz, a faixa confiável termina em ~975 Hz.
Para avaliar soprano até C6, use `fmax_hz=1200` explicitamente — o valor maior aumenta
falsos vozeados em ruído, por isso não é o padrão. Um ajuste definitivo (busca adaptativa
ou pós-processamento de oitava) depende de dados de voz real (T1.15).

> Esses valores são o ponto de partida medido, não uma garantia de qualidade em vozes
> reais. O dataset de referência (T1.15) ainda não foi avaliado.

## 10. Avaliação e métricas

| Métrica | O que mede | Como calcular |
| --- | --- | --- |
| Acurácia bruta (RPA) | % de quadros com pitch dentro de uma tolerância. | Comparar com anotação de referência. |
| Acurácia de contorno (RCA) | Acurácia considerando voz/não voz. | Incluir quadros não voiced. |
| Erro médio em cents | Desvio sistemático. | Média de |cents| nos quadros corretos. |
| Taxa de erro de oitava | % de quadros com erro de ±12 semitons. | Contar saltos de oitava. |
| Precisão/recall de notas | Qualidade da segmentação. | Comparar eventos com anotação. |
| F1 de notas | Equilíbrio entre precisão e recall. | Com tolerância de onset/duração. |
| Latência | Tempo até o resultado. | Medir por duração de áudio. |
| Estabilidade | Saltos imotivados entre quadros. | Contar mudanças de oitava por segundo. |

Datasets candidatos: MIR-1K (vozes com acompanhamento), PTDB-TUG (voz e EGG),
gravações próprias anotadas manualmente. A escolha deve considerar licença e adequação ao
português brasileiro.

### Métricas implementadas

`backend/app/audio_engine/metrics.py` implementa métricas puras, independentes do
estimador:

| Função | Medida |
| --- | --- |
| `absolute_frequency_error_hz` | Erro absoluto em Hz. |
| `cents_error` / `absolute_cents_error` | Desvio com sinal e valor absoluto em cents. |
| `voiced_frame_rate` | Fração de frames com pitch. |
| `mean_absolute_cents_error` | Média dos erros absolutos nos frames comparáveis. |
| `octave_error_rate` | Fração de frames com erro de oitava, com tolerância configurável. |

As métricas ignoram frames sem estimativa ou sem referência e rejeitam sequências
incomparáveis, para não produzir números artificiais.

O ambiente reproduzível que executa essas métricas contra gravações e referências vive em
`backend/evaluation` (CLI, manifesto JSON e fixtures sintéticas); o procedimento e os
resultados consolidados estão em [10 — Avaliação do estimador pYIN](10-avaliacao-pitch.md).

### Medições em sinais sintéticos

Medições exploratórias com senoides puras, 22.050 Hz, janela 2048 e hop 256:

| Sinal | Resultado |
| --- | --- |
| 110, 220, 440 e 880 Hz | Mediana dentro de ~10 cents da referência; sem erro de oitava. |
| Silêncio | Nenhum frame voiced. |
| Ruído branco | Taxa de vozeamento baixa, sem pitch estável. |
| Ruído leve + 220 Hz | F0 de 220 Hz preservada. |
| 220 → 440 Hz em 0,5 s | Cada trecho rastreado na altura correta. |
| 987,77 Hz | pYIN escolhe ~493,66 Hz: **erro de oitava** acima de ~950 Hz. |
| Estéreo 2-D | Precisa de downmix explícito; a Librosa interpreta a matriz como sinal. |

O erro de oitava em frequências altas é uma limitação conhecida do baseline e está
registrado no ADR-009. Ele **não** foi mascarado por tolerância: os testes cobrem 110–880
Hz e a faixa superior permanece documentada como risco.

> Ainda não há medição em vozes reais nem em dataset anotado. Os números acima valem
> apenas para os sinais sintéticos descritos.

## 11. Processamento em tempo real

Requisitos e restrições:

- `AudioWorklet` roda na thread de áudio; não deve fazer processamento pesado.
- Buffers pequenos (128 amostras) reduzem latência, mas aumentam a frequência de
  chamadas.
- A estimação de F0 pode rodar em um `Worker` a partir de buffers copiados.
- O desenho do piano roll deve usar `requestAnimationFrame` e atualizar apenas a
  viewport visível.
- Latência total = captura + processamento + renderização. Cada parcela deve ser medida.

A primeira versão pode ser offline (analisar após parar a gravação) e evoluir para tempo
real somente após medir a latência.

## 12. Privacidade e custo

- Análise local evita enviar voz a servidores.
- Se o servidor for usado, enviar apenas o arquivo fechado, com retenção definida.
- Reamostragem e mono reduzem custo sem perda relevante para pitch.
- Modelos neurais só entram se os algoritmos clássicos não atenderem às metas.

## 13. Escopo implementado e pendências

Implementado nesta etapa (Marco 1, parte inicial):

- Conversão pura frequência ↔ MIDI ↔ nota (`backend/app/audio_engine/notes.py`).
- Contratos de domínio `PitchFrame`, `NoteEvent`, `AnalysisResult` e metadados
  (`backend/app/audio_engine/contracts.py`), espelhados em Pydantic na borda.
- Estimador de F0 com `librosa.pyin` (`backend/app/audio_engine/pitch.py`).
- Segmentação de notas em módulo puro (`backend/app/audio_engine/segmentation.py`),
  preenchendo `AnalysisResult.notes` e registrando os parâmetros efetivos.
- Métricas de avaliação (`backend/app/audio_engine/metrics.py`).
- Ambiente de avaliação reproduzível (`backend/evaluation/`), com manifesto de
  referências, fixtures sintéticas e checagem qualitativa em fala real.
- Testes com sinais sintéticos de 110, 220, 440 e 880 Hz, silêncio, ruído, estéreo e
  trechos com frequências distintas, além de B5/C6 com `fmax_hz=1200`.
- Monitor ao vivo com piano roll, notas segmentadas provisórias e retenção de pitch.
- Exportação MIDI das notas segmentadas (`backend/app/audio_engine/midi_export.py`), sem
  quantização e sem reenviar o áudio, exposta em `POST /analysis/midi`.

Pendências técnicas identificadas na investigação da borda de busca:

- Busca adaptativa de `fmax` ou pós-processamento de oitava para cobrir B5/C6 sem
  aumentar falsos vozeados em ruído.
- Política de confiança para a segmentação: em fala real, o flag `voiced` do pYIN marca
  ~75% dos frames, mas a confiança mediana é ~0,01 — o flag sozinho não basta.

Ainda fora do escopo:

- Correção de oitava e suavização temporal adicional.
- Correção de pitch e resíntese.
- Separação de fontes e acompanhamento em tempo real.
- Persistência e catálogo de análises.
