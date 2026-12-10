# 15 — Representação de notas ao vivo

Esta etapa audita o caminho entre a captura do microfone e os blocos desenhados no
piano roll. O objetivo não é redesenhar a interface: é garantir que início, duração,
transição, silêncio e incerteza mostrados ao usuário correspondam ao áudio capturado.

A referência principal é a gravação real `singing_notes_2026-12-01.wav`, com a anotação
versionada em `backend/research/pitch_benchmark/data/singing_annotations.json`. O áudio
continua fora do Git; os testes que dependem dele são pulados quando o arquivo não
existe.

## 1. Fluxo de dados

```mermaid
flowchart LR
    A["Microfone<br/>AudioWorklet<br/>blocos de ~10 ms"] --> B["Worker<br/>YIN 48 ms / hop 12 ms"]
    B --> C["pitchTracker<br/>oitava + mediana curta"]
    C --> D["LiveEvent<br/>tracking / quiet / uncertain"]
    D --> E["LiveHistory<br/>últimos 10 s"]
    E --> F["segmentLiveNotes<br/>núcleos + atribuição"]
    E --> G["pitchPresenter<br/>retenção de 0,2 s"]
    F --> H["LiveChart + Canvas<br/>notas e curva"]
    G --> H
```

Os níveis ficam separados de propósito:

| Nível | Onde vive | O que contém |
| --- | --- | --- |
| Áudio bruto | `AudioWorklet`/`capture.ts` | Amostras PCM; não é guardado no histórico. |
| Pitch candidato | `yin.ts` | Frequência, periodicidade e motivo do estado; só vai para diagnóstico. |
| Pitch rastreado | `pitchTracker.ts` → `LiveObservation.frame` | Frequência após confirmação de oitava e mediana curta. |
| Pitch apresentado | `pitchPresentation.ts` | Cópia para a UI, com retenção de 0,2 s apenas em estado `retained`. |
| Eventos musicais | `noteSegmentation.ts` | Notas derivadas dos eventos; não alteram o histórico nem a curva. |
| Renderização | `pianoRoll.ts` | Blocos, curva contínua, playhead e faixas de status. |

A retenção de apresentação nunca alimenta a segmentação. Se o detector fica incerto, a
UI pode manter o último valor por 0,2 s, mas o histórico continua com o estado
`uncertain` e a segmentação não atravessa essa incerteza.

## 2. Tempo e latência

- `frame.timeSeconds` é o centro da janela de 48 ms no relógio do áudio. O worker usa
  a origem do primeiro bloco e o hop de 12 ms, então os quadros são igualmente espaçados.
- O histórico guarda 10 s. O playhead usa `AudioContext.currentTime` menos a origem e o
  eixo horizontal reserva 0,35 s depois de "agora".
- O bloco de nota começa no primeiro quadro confiável atribuído ao núcleo e termina no
  último quadro contíguo. Não há arredondamento para semitom nem quantização temporal.
- A nota provisória é a última nota em andamento; ela só deixa de ser provisória quando
  silêncio, incerteza ou troca de pitch confirmam o fim.

Latência observada (gravação real):

| Etapa | Ordem de grandeza |
| --- | --- |
| Captura no `AudioWorklet` | até 4 buffers de 10 ms = 40 ms |
| Estimador YIN | ~1,0–1,6 ms por quadro |
| Tracker | +1 quadro = 12 ms (MAE de 0,63 cents no alinhamento) |
| Segmentação | exige ~0,12 s de nota + janela de suavização; não é atraso de CPU |
| Renderização | próximo `requestAnimationFrame` (≤ 16,7 ms) |

O atraso de 128–332 ms até a primeira nota confiável é sobretudo físico: a periodicidade
do ataque sobe devagar. O pYIN apresenta latência semelhante, e reduzir a janela de
análise não melhorou o tempo até a nota correta nos testes anteriores. A segmentação
não adiciona retenção: o bloco pode aparecer depois do primeiro quadro confiável, mas
nunca é prolongado pela apresentação.

## 3. Problemas encontrados e correções

### 3.1 Atribuição global criava blocos sobrepostos

A versão anterior escolhia, para cada quadro, o núcleo de pitch mais próximo **no
domínio da frequência**, sem considerar o tempo. Quando a mesma altura aparecia em duas
frases (por exemplo C3 em 4,9 s e 6,6 s), os quadros das duas frases podiam cair no
mesmo núcleo. O bloco ia do primeiro ao último quadro atribuído, atravessando todas as
notas intermediárias.

Na gravação real isso produzia **16 pares de blocos sobrepostos**, com sobreposição
máxima de **2,72 s** e **21,56 s** de sobreposição acumulada em 27,86 s. O piano roll
mostrava blocos longos por cima de notas diferentes.

Correção em `frontend/src/audio/live/noteSegmentation.ts` e no espelho
`backend/app/audio_engine/segmentation.py`:

1. um quadro dentro de um núcleo pertence àquele núcleo, mesmo que exista outro com a
   mesma altura em outro instante;
2. quadros de transição vão para o núcleo vizinho mais próximo em pitch;
3. os quadros atribuídos a um núcleo são divididos em trechos contíguos; uma excursão
   profunda e uma volta ao mesmo centro geram duas notas, não um bloco que engole o
   meio.

O resultado não depende de suavização nova e preserva a curva bruta.

### 3.2 Vibrato lento fragmentava a nota

A janela de estabilidade de 0,2 s cobre bem vibrato de 5–7 Hz, mas não um ciclo de
2–3 Hz. Metade de um ciclo parece uma mudança real de altura, então um vibrato lento de
50 cents virava oito blocos de ~0,25 s.

A estabilidade agora é aceita por **duas janelas**: a curta de 0,20 s, que mantém o
ataque responsivo, ou uma janela longa de 0,60 s, que cobre um ciclo completo de vibrato
lento. Uma rampa real falha nas duas porque não volta ao centro; um glissando contínuo
continua sem gerar nota. Como a janela curta continua valendo, o início do bloco não
passa a esperar 0,6 s.

Ainda há fragmentação quando a oscilação é muito ampla e cruza um semitom (por exemplo
2 Hz com 80 cents, ou 1,5 Hz com 100 cents). Nesses casos o segmentador prefere não unir
tudo, porque a mesma evidência poderia esconder uma mudança real de nota. Na gravação
real, o trecho de `5,54–6,43 s` (vibrato de ~127 cents de pico a pico) ainda vira três
blocos por esse motivo.

### 3.3 Silêncio inicial aparecia como incerteza

O estimador começa com piso de ruído conservador em -70 dBFS para não engolir uma nota
que comece junto com a captura. Com ruído de sala em torno de -56 dBFS, esse piso
mantinha o monitor `active` e sem vale periódico pelos primeiros ~0,5 s: 39 quadros
`uncertain` antes de a adaptação lenta alcançar o ruído. Não era voz; era o piso
inicial.

Correção em `frontend/src/audio/live/yin.ts` e no espelho
`backend/research/pitch_benchmark/detectors/frontend_yin.py`: nos primeiros 8 quadros
(~96 ms), um quadro com periodicidade claramente de ruído (< 0,5) e nível baixo
(≤ -45 dBFS) fixa o piso no nível observado, limitado ao teto de -48 dBFS. Uma nota
real tem periodicidade alta e não semeia o piso; o limite de nível evita engolir um
ataque audível; a janela curta garante que a semeadura nunca ocorre durante o canto.
Na gravação real, os quadros `uncertain` dentro das janelas de silêncio caíram de 39
para 0 (com 50 ms de guarda) e 685/685 quadros ficaram `quiet`.

O diagnóstico por quadro também passou a registrar os motivos `low-periodicity`,
`pitch-change` e `confirming`, a periodicidade do candidato e a do vale escolhido, o
pitch aceito anterior e a distância em cents, além de como o quadro foi aceito. Esses
campos e motivos são somente diagnóstico: não alteram a decisão de aceitação.

### 3.4 Métricas objetivas

`frontend/tests/liveNoteMetrics.test.mjs` reproduz a gravação real no pipeline do
frontend, segmenta as notas e compara com a anotação:

- cobertura dos trechos anotados;
- erro de início, fim e duração;
- fragmentação (mais de um bloco para o mesmo trecho);
- fusão (um bloco escolhido para mais de um trecho);
- sobreposição entre blocos;
- notas com centro dentro de janelas de silêncio.

O casamento usa tolerância de 75 cents e pelo menos 20 ms de sobreposição. É uma
referência de trechos estáveis, não uma transcrição nota a nota: trechos de passagem
muito curtos podem não gerar núcleo estável.

### 3.5 Transições e canto contínuo

A pergunta desta etapa era se o monitor perde tracking durante o canto contínuo,
sobretudo nas transições. A gravação real (WAV `singing_notes_2026-12-01.wav`,
decode direto do AAC `WhatsApp Audio 2026-12-01 at 22.05.40.aac`; reexecutar sobre o
AAC decodificado reproduz os mesmos números) foi separada em dois tipos de transição:
com pausa (a próxima nota começa mais de 60 ms depois do fim da anterior) e sem pausa
(gap ≤ 60 ms, o caso do canto legato). A tabela usa os quadros na vizinhança de cada
fronteira (±60 ms):

| Transição | Quadros | tracking | uncertain | quiet |
| --- | --- | --- | --- | --- |
| Contígua (gap ≤ 60 ms) | 182 | **96,2%** | 3,8% | **0,0%** |
| Com pausa (gap > 60 ms) | 1097 | 25,0% | 18,2% | 56,8% |

As interrupções longas que pareciam perda de tracking coincidem com pausas reais da
gravação. Por exemplo, `16,068–16,248 s` fica entre notas anotadas em `16,056` e
`16,224`; `16,573–16,729 s` entre `16,428` e `16,716`; `11,958–12,054 s` entre
`11,964` e `12,264`; `19,866–20,082 s` entre `19,764` e `20,064`. Nesses trechos o
RMS cai 10–20 dB e os detectores de referência (pYIN e Praat) também ficam sem pitch.
Não é o YIN rejeitando voz: é silêncio/articulação entre frases.

Dentro das notas anotadas, 97,2% dos quadros ficam em `tracking`; os 2,8% restantes
estão quase todos a 0–16% ou 92–100% da nota, isto é, na borda em que a janela de
48 ms ainda contém a nota vizinha ou a pausa. A única exceção é um deslize rápido de
altura em `8,53 s`, que ocupa três quadros (36 ms).

As notas da gravação são curtas (0,16–1,04 s) e separadas por pausas; os trechos
contíguos reais são transições de 12 ms entre notas, não uma frase longa sem pausa.
Por isso o legato realmente sustentado, sem vale de energia, é coberto pelo teste
sintético de `frontend/tests/liveTransitions.test.mjs`.

Três alternativas foram medidas antes de qualquer alteração:

1. **Janela menor.** Reavaliar com janela de 40 ms e 36 ms não aumentou o tracking em
   transições (53,7% → 53,7% → 53,5%) e não mudou o erro mediano das notas estáveis
   (12,3 → 12,4 → 12,5 cents). A incerteza vem do conteúdo (duas alturas na janela ou
   energia baixa), não do comprimento da janela.
2. **Confirmação mais curta.** `CONFIRM_FRAMES = 2` não alterou nenhum número: os
   quadros `confirming` são isolados, não formam sequência de dois. A confirmação de
   três quadros não é o gargalo.
3. **Entrada mais frouxa.** Aceitar no primeiro quadro com periodicidade ≥ 0,78 ganha
   ~1 quadro por transição contígua (96,2% → 96,7%), mas aceita quadros dentro de
   pausas reais (tracking em pausa sobe de 25,0% para 25,6%): inventa pitch onde os
   detectores de referência estão em silêncio. Baixar `ENTER_PERIODICITY` para 0,82
   ganha o mesmo quadro sem mexer nas pausas, porém reduz a margem contra ruído
   periódico e piora levemente o erro das notas (12,3 → 12,4 cents). Nenhum dos dois
   compensa o risco.

Conclusão: **o detector não estava perdendo tracking em canto contínuo nesta
gravação**. A incerteza restante é pausa real ou a mistura inevitável de duas alturas
na janela de 48 ms. Por isso nenhum limiar foi alterado; a garantia ficou travada em
`frontend/tests/liveTransitions.test.mjs`, que exige tracking ≥ 90% e nenhum `quiet`
nas transições contíguas, e impede preencher pausas reais com pitch.

Se a perda aparecer no monitor com microfone real, o caminho para atribuí-la é abrir
`?liveDiagnostics=1`: o console passa a mostrar, a cada segundo, `states`, `reasons`,
`longestUncertainRun` e `noiseFloorDbfs`. Uma lacuna de captura aparece como evento
`gap`/estado `missing` (e reinicia o piso de ruído), não como `uncertain`; pausa real
aparece como `quiet`; mistura de duas notas aparece como `low-periodicity` com
periodicidade entre ~0,5 e 0,8. Isso separa problema de captura, pausa e transição.

### 3.6 Nota curta entre notas longas era engolida

A estabilidade de um quadro era aceita apenas por janelas de 0,20 s (ataque) e 0,60 s
(vibrato). Uma nota de ~0,2 s entre duas notas longas não cabe inteira em nenhuma das
duas: a janela sempre inclui o vizinho de altura diferente, o desvio e a dispersão
estouram e a nota não forma núcleo. O caso sintético `A4 (0,5 s) → C5 (0,2 s) → A4`
produzia **duas** notas e perdia o C5.

A correção aceita uma terceira janela, com a duração da menor nota aceita
(`minNoteSeconds`, 0,12 s). Um patamar que dura ao menos isso já é evidência de nota; a
janela é **adicional**, não substitui as anteriores, então vibrato e notas longas
continuam cobertos e o glissando contínuo continua sem gerar bloco. Em
`noteSegmentation.ts` e `segmentation.py`, a mudança é uma linha em `stableAt`/`stable_at`.

Na gravação real, a mudança recupera cinco trechos curtos que antes não tinham bloco
(`2,78 s`, `4,34 s`, `7,44 s`, `11,32 s` e `21,67 s`). O custo é pequeno: o erro de fim
p95 sobe de 162 ms para 174 ms e a duração mediana de 42 ms para 48 ms, porque os novos
blocos incluem bordas que antes eram descartadas.

| Métrica (gravação real) | Antes de 3.6 | Depois de 3.6 |
| --- | --- | --- |
| Blocos segmentados | 31 | 34 |
| Trechos com bloco dedicado | 24/33 | **29/33** |
| Fragmentação extra | 5 | **4** |
| Blocos fundidos | 1 | 1 |
| Sobreposições | 0 | **0** |
| Notas dentro de silêncio | 0 | **0** |
| Erro de início, mediana | 31 ms | 29 ms |
| Erro de início, p95 | 235 ms | 235 ms |
| Erro de fim, mediana | 20 ms | 23 ms |
| Erro de fim, p95 | 162 ms | 174 ms |
| Erro de duração, mediana | 42 ms | 48 ms |

Os quatro trechos anotados que continuam sem bloco (`1,91 s`, `7,69 s`, `25,63 s` e
`26,22 s`) são rampas de passagem entre duas notas, não patamares: a F0 não fica estável
por 0,12 s em nenhum deles. Criar bloco ali exigiria inventar uma nota que o áudio não
sustenta.

## 4. Antes e depois na gravação real

| Métrica | Antes | Depois |
| --- | --- | --- |
| Blocos segmentados | 33 | 31 |
| Pares de blocos sobrepostos | 16 | **0** |
| Maior sobreposição | 2.716 ms | **0 ms** |
| Fragmentação extra (blocos além do primeiro por trecho) | 12 | **5** |
| Blocos fundidos (um bloco para vários trechos) | 4 | **1** |
| Erro absoluto de início, mediana | 31,9 ms | 31,4 ms |
| Erro absoluto de início, p95 | 1.672,6 ms | **234,6 ms** |
| Erro absoluto de fim, mediana | 24,0 ms | 20,4 ms |
| Erro absoluto de fim, p95 | 2.026,3 ms | **162,2 ms** |
| Erro absoluto de duração, mediana | 48,2 ms | 42,4 ms |
| Erro absoluto de duração, p95 | 2.176,1 ms | **443,3 ms** |
| Notas dentro de silêncio anotado | 0 | 0 |
| Trechos estáveis com bloco dedicado | 28/33 | 24/33 |

A cobertura de 28/33 antes era inflada pela fusão: um bloco longo "cobria" vários
trechos ao mesmo tempo. Depois, 24 dos 33 trechos estáveis têm um bloco próprio. Os
nove restantes são passagens rápidas em que a F0 não forma um patamar estável (por
exemplo 2,78 s, 4,34 s, 7,44 s e 11,32 s); eles continuam visíveis na curva contínua,
mas não viram bloco. A cobertura de quadros do detector permanece 96,6%.

A seção 3.6 recuperou cinco desses trechos com a janela curta de estabilidade,
elevando a cobertura para 29/33 e reduzindo a fragmentação extra de 5 para 4. Os números
desta tabela descrevem apenas a correção de sobreposição de 3.1 e são mantidos como
histórico.

## 5. Testes

- `frontend/tests/noteSegmentation.test.mjs`: vibrato de 6 Hz, vibrato lento de 2 Hz,
  glissando, semitons adjacentes, silêncio, lacuna de captura, notas repetidas com
  outra nota no meio e nota curta entre duas longas.
- `backend/tests/test_segmentation.py`: os mesmos cenários no segmentador autoritativo,
  incluindo a nota curta entre duas longas.
- `frontend/tests/liveDetection.test.mjs`: tons puros, harmônicos, ruído, piso de ruído
  no início da captura, period doubling e diagnósticos por quadro.
- `backend/tests/test_pitch_benchmark.py`: equivalentes do porte Python, incluindo
  silêncio, ruído branco e o piso no início da captura.
- `frontend/tests/liveNoteMetrics.test.mjs`: regressão com a gravação real quando o WAV
  e a anotação estão presentes; caso contrário, o teste é pulado explicitamente.
- `frontend/tests/liveTransitions.test.mjs`: canto legato sintético com e sem vibrato
  (tracking ≥ 95%, sem `quiet`, sem erro de oitava) e regressão de transições na
  gravação real (contíguas mantêm tracking; pausas reais continuam silenciosas).
- `frontend/tests/liveChart.test.mjs`: blocos finalizados/provisórios, curva, retenção,
  silêncio, incerteza e lacunas continuam desenhados como camadas distintas.

## 6. Limitações e próximos passos

- A anotação real é de trechos estáveis, não de notas musicais completas. Ela permite
  medir erro de borda e fragmentação nos trechos anotados, mas não prova recall de
  todas as notas rápidas.
- Passagens muito curtas ou sem patamar estável aparecem só na curva, não como bloco.
  Isso é deliberado: criar um bloco para cada semitom de um glissando seria pior. Um
  glissando contínuo de 12 semitons/s produz **zero** blocos; a curva mostra o
  movimento, mas não há nota estável para representar.
- Vibrato muito amplo que cruza um semitom ainda pode fragmentar. Unir esses blocos
  exigiria distinguir oscilação de mudança real com mais contexto; não foi feito nesta
  etapa para não esconder transições. O caso de `5,54–6,43 s` (~127 cents de pico a
  pico) continua com três blocos.
- Duas notas rearticuladas adjacentes separadas por menos de um semitom e sem silêncio
  (por exemplo `22,73–23,60 s`, 68 cents de diferença) são fundidas em um bloco. A
  segmentação usa só pitch; sem envelope de energia ou onset, a diferença é menor que o
  raio de separação e não há evidência para dividir sem inventar.
- A janela curta usa `minNoteSeconds`; diminuí-la muito (abaixo de ~0,1 s) aumenta a
  sensibilidade a jitter e pode fragmentar notas. O padrão de 0,12 s foi escolhido com a
  gravação real e os cenários sintéticos.
- O atraso de captura de até 40 ms e o atraso físico do ataque não foram alterados.
  Reduzir buffers ou janela de análise é uma decisão separada, com impacto em saltos e
  ruído.
- A interface não foi redesenhada. Rótulos dentro dos blocos, destaque da nota atual e
  edição de notas são melhorias visuais para uma etapa própria.
