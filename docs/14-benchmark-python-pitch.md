# 14 — Benchmark Python de detectores de F0

Este documento registra a pesquisa e a prova de conceito (PoC) que comparam bibliotecas
open-source de detecção de F0 com o detector YIN do monitor ao vivo. As medições foram
feitas em 01/12/2026 com Python 3.12.13 no Windows 10 (build 19045), usando o mesmo
conjunto de sinais para todos os detectores. Nenhum número aqui é estimativa.

A PoC é isolada: vive em `backend/research/pitch_benchmark/` e **não** altera o detector
de produção, o `pitchTracker`, a apresentação, o piano roll, a segmentação, o fluxo pYIN
offline nem a importação/exportação de áudio e MIDI.

## 1. Objetivo e escopo

Objetivos:

- Medir alternativas a `frontend/src/audio/live/yin.ts` em sinais com referência
  conhecida e em gravações reais.
- Separar três desfechos que o monitor confunde com frequência: silêncio, sinal não
  periódico e pitch detectado.
- Quantificar custo por quadro, latência de saída, erro de oitava, estabilidade e
  comportamento em transições.
- Decidir, com dados, se vale migrar o detector ao vivo para Python (arquitetura A) ou
  manter a detecção no navegador (arquitetura B).

Fora de escopo: integrar qualquer biblioteca à API, alterar o contrato do frontend,
substituir o pYIN offline ou instalar dependências pesadas (PyTorch, Essentia, pyWorld).

## 2. Bibliotecas investigadas

| Biblioteca | Implementação | Python 3.12 / Windows | Instalação | Dependências nativas | Licença | Streaming | Latência | Silêncio / confiança | Canto |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **aubio 0.4.9** | C + bindings SWIG | Sim; compila com MSVC | sdist da fonte (`uv sync --extra benchmark`, ~24 s) | Nenhuma além do compilador | GPL-3.0-or-later | Sim (`pitch` consome hops) | Baixa: 0,02–0,08 ms/quadro | `set_silence` em dBFS fixo; confiança 0–1 (não calibrada) | Razoável; sem `fmin/fmax` e sem correção de subharmônico |
| **Praat 6.1.38 via Parselmouth 0.4.7** | C++ + SWIG | Sim; wheel `cp312 win_amd64` | `uv sync --extra benchmark` | Nenhuma | GPL-3.0-or-later | Não; API natural é arquivo inteiro | Média: 0,21 ms/quadro em janelas de 48 ms | `voicing_threshold`, `silence_threshold`, força de periodicidade | Boa em janelas curtas; perde continuidade entre janelas |
| **Librosa 0.11 (`pyin`)** | Python/NumPy/Numba | Sim; já instalada | Já é dependência do app | Nenhuma | ISC | Não (HMM/Viterbi global) | 8,0 ms/quadro amortizado com janela 48 ms/hop 12 ms | `voiced_flag`, `voiced_prob` (não calibrada) | Boa acurácia; inviável para tempo real causal |
| **TorchCrepe / CREPE** | Python + PyTorch | Sim (com PyTorch) | Requer PyTorch (~200 MB CPU, mais com CUDA) | PyTorch, resampling para 16 kHz | MIT | Sim, com janelas de 1024 amostras a 16 kHz | Média/alta sem GPU | Probabilidade de vozeamento bem calibrada | Melhor robustez em ruído na literatura; custo alto |
| **Essentia** | C++ + Python | **Não** (wheels só `cp314` macOS/manylinux; sem Windows) | Não instalável neste ambiente | — | AGPL-3.0-only | Sim | Baixa | `pitch_yin`, `pitch_melodia` | Promissora, mas bloqueada por plataforma e licença |
| **pyWorld** | C++ + Cython | **Não** (wheels só `cp36`–`cp38`; sem `cp312`) | Compilação da fonte pesada | Cython/C++ | MIT | Sim | Baixa | F0 por quadro, sem gate de vozeamento | Vocoder, não detector de canto |
| **swift-f0 0.3.0** | ONNX + Python | Sim; wheel `py3-none-any` | `uv pip install swift-f0` + `onnxruntime` | ONNX Runtime | MIT | Sim (janelas) | Baixa/média | Modelo neural com confiança | Candidata para arquitetura B (ONNX Runtime Web) |

Métodos do aubio exercitados: `yin`, `yinfft`, `yinfast`. Os métodos neurais e os que
exigem wheel indisponível foram descartados desta rodada — a decisão está registrada na
seção 10.

## 3. Arquitetura da PoC

| Arquivo | Papel |
| --- | --- |
| `research/pitch_benchmark/models.py` | `Framing`, `Segment`, `TestCase`, `FrameEstimate`, `DetectorInfo`, `DetectorUnavailable`. |
| `research/pitch_benchmark/signals.py` | Geração determinística dos 20 casos sintéticos. |
| `research/pitch_benchmark/detectors/frontend_yin.py` | Porte de `yin.ts` e de `pitchTracker.ts` (variantes `frontend-yin` e `frontend-live`). |
| `research/pitch_benchmark/detectors/aubio_detector.py` | aubio `yin`, `yinfft`, `yinfast`. |
| `research/pitch_benchmark/detectors/praat.py` | Praat `to_pitch_ac` em janelas deslizantes. |
| `research/pitch_benchmark/detectors/pyin_detector.py` | `librosa.pyin` no mesmo enquadramento. |
| `research/pitch_benchmark/metrics.py` | Métricas por segmento, por caso e agregadas. |
| `research/pitch_benchmark/benchmark.py` | Execução, ambiente e serialização. |
| `research/pitch_benchmark/fixtures.py` | Análise qualitativa de WAVs reais (sem referência). |
| `research/pitch_benchmark/report.py`, `cli.py`, `__main__.py` | Console, Markdown, JSON e CLI. |
| `tests/test_pitch_benchmark.py` | Sinais, porte do YIN, tracker, métricas, detectores opcionais e smoke do relatório. |

Todos os detectores recebem o **mesmo array** e o mesmo `Framing`, com `sample_rate_hz`,
`window_seconds`, `hop_seconds`, `fmin_hz` e `fmax_hz` explícitos. O contrato de saída é
o do monitor: `state ∈ {tracking, quiet, uncertain}`, `frequency_hz`, `confidence`,
`compute_ms` e campos auxiliares (`raw_hz`, `periodicity`, `rms_dbfs`).

Mapeamentos específicos:

- **frontend**: o porte mantém o piso fixo `LIVE_MIN_HZ = 65` do TypeScript; `fmin_hz` só
  é aplicado nas métricas. É uma diferença real entre os adaptadores, registrada nos
  metadados de cada detector.
- **aubio**: a API não expõe `fmin/fmax`; a faixa é aplicada apenas nas métricas. O gate
  de silêncio foi fixado em `-70 dBFS` (o padrão é `-50 dBFS`) para não silenciar notas
  baixas; a decisão "nota" é apenas `frequência > 0`.
- **aubio `yinfft`/`yinfast`**: exigem buffer potência de 2; usam 1024 amostras
  (42,7 ms a 24 kHz) em vez de 1152 (48 ms). A diferença está registrada nos metadados.
- **Praat**: cada janela de 48 ms vira um `Sound` e é analisada com `to_pitch_ac`
  (`pitch_floor=fmin`, `pitch_ceiling=fmax`, `silence_threshold=0`,
  `voicing_threshold=0.45`); a confiança é `strength` do quadro selecionado.
- **pYIN**: não causal. O custo por quadro é o total dividido pelo número de quadros
  (throughput amortizado), e o relatório marca `causal: não`.

## 4. Casos e enquadramento

Taxa de análise **24 kHz** (equivalente ao sinal já decimado do monitor ao vivo), janela
de **48 ms** (1152 amostras), hop de **12 ms** (288 amostras), faixa **65–1000 Hz**.
Cada caso tem 50 ms de guarda nas bordas; ruídos são avaliados após 1 s, para permitir a
adaptação do piso.

| Grupo | Casos | O que verifica |
| --- | --- | --- |
| Silêncio | `silence_digital` | Zeros exatos nunca viram nota. |
| Ruído | `noise_white_40`, `noise_white_60`, `noise_variable`, `nonperiodic_burst` | Ruído constante, variável e audível não é nota. |
| Tons puros | `tone_pure_65`, `220`, `440`, `880`, `988` | Acurácia nos extremos e no meio da faixa. |
| Limite de faixa | `tone_above_fmax_1046` | 1046,5 Hz com `fmax=1000` deve ser rejeitado. |
| Voz sintética | `harmonic_110`, `harmonic_220` | 8 harmônicos com decaimento 1/n. |
| Fundamental fraca | `weak_fundamental_220`, `very_weak_fundamental_220` | F0 em 0,2 e 0,1 contra 2º harmônico em 0,8 e 0,9. |
| Robustez | `voice_over_noise_220`, `low_intensity_220` | Nota a −30 dBFS sobre ruído a −60; nota a ~−46 dBFS com ruído a −70. |
| Contornos | `vibrato_a4`, `glissando_a3_a4`, `step_octave_220_440` | Vibrato de 100 cents pico a pico, glissando de 1200 cents/s e mudança real de oitava. |

Gravações reais usadas apenas para análise qualitativa (sem referência): `libri1/2/3.wav`
(fala, LibriSpeech CC BY 4.0), `sustained_range_mono/stereo.wav`, `transitions_a3_a4.wav`
e `vibrato_a4.wav` (fixtures sintéticas em 22.050 Hz, taxa nativa, sem reamostragem).

## 5. Métricas

| Métrica | Definição |
| --- | --- |
| Tracking | Quadros com `state=tracking` e frequência. Em trechos sem pitch, é falso positivo. |
| Acerto ≤50 cents | `correct / todos os quadros de pitch`; exige faixa válida e desvio ≤50 cents. |
| Precisão ≤50 cents | `correct / quadros com tracking`. |
| Erro de oitava | Desvio a menos de 50 cents de um múltiplo não nulo de 1200 cents. |
| Fora da faixa | Qualquer tracking fora de `[fmin, fmax]` conta como erro. |
| Custo | Tempo de CPU por quadro (p50/p95). |
| Atraso de saída | `janela / 2 + CPU p50`, apenas para detectores causais. |
| Estabilidade | Saltos de oitava e trocas de estado por segundo em notas constantes. |
| Vibrato | Mediana do desvio (centro) e p5–p95 do desvio em relação ao contorno ideal. |
| Glissando | MAE em cents contra a referência exponencial. |
| Ajuste | Tempo do evento musical até o primeiro quadro correto. |

`uncertain` **não** é tratado como acerto: a taxa de acerto tem o total de quadros no
denominador. Reduzir incerteza sem acertar não melhora nenhum número.

## 6. Resultados — suite sintética

Ambiente: Python 3.12.13, NumPy 2.5.5, SciPy 1.18.1, Librosa 0.11.0, aubio 0.4.9,
Parselmouth 0.4.7 (Praat 6.1.38). Total: **1745 quadros de pitch**, 122 de silêncio,
353 de ruído e 116 fora da faixa.

| Detector | Tracking % | Acerto ≤50c % | Precisão ≤50c % | Mediana \|cents\| | p95 \|cents\| | Erro de oitava % | Confiança mediana |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `frontend-live` | 100,0 | 100,0 | 100,0 | 0,1 | 24,8 | 0,0 | 0,999 |
| `frontend-yin` | 100,0 | 100,0 | 100,0 | 0,1 | 9,0 | 0,0 | 0,999 |
| `aubio-yin` | 100,0 | 86,7 | 86,7 | 0,8 | 1205,3 | 13,3 | 0,997 |
| `aubio-yinfft` | 100,0 | 86,7 | 86,7 | 3,5 | 1204,1 | 6,7 | 0,000 |
| `aubio-yinfast` | 100,0 | 86,7 | 86,7 | 0,9 | 1204,7 | 13,3 | 0,997 |
| `praat-ac` | 100,0 | 99,9 | 99,9 | 0,0 | 2,6 | 0,0 | 1,000 |
| `librosa-pyin` | 100,0 | 93,4 | 93,4 | 0,8 | 1199,2 | 6,6 | 0,827 |

Rejeição e custo:

| Detector | Silêncio → nota % | Ruído → nota % | Fora da faixa → nota % | Não-nota → nota % | CPU p50 (ms) | CPU p95 (ms) | Atraso p50 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `frontend-live` | 0,0 | 0,0 | 0,0 | 0,0 | 1,08 | 1,64 | 25,08 |
| `frontend-yin` | 0,0 | 0,0 | 0,0 | 0,0 | 1,08 | 1,64 | 25,08 |
| `aubio-yin` | 0,0 | 100,0 | 100,0 | 79,4 | 0,08 | 0,44 | 24,08 |
| `aubio-yinfft` | 0,0 | 41,5 | 100,0 | 44,5 | 0,02 | 0,04 | 24,02 |
| `aubio-yinfast` | 0,0 | 100,0 | 100,0 | 79,4 | 0,04 | 0,06 | 24,04 |
| `praat-ac` | 0,0 | 0,0 | 100,0 | 19,6 | 0,21 | 0,29 | 24,21 |
| `librosa-pyin` | 0,0 | 9,3 | 100,0 | 25,2 | 8,01 | 9,97 | — (não causal) |

Acerto por caso crítico:

| Caso | `frontend-yin` | `aubio-yin` | `aubio-yinfft` | `praat-ac` | `librosa-pyin` |
| --- | --- | --- | --- | --- | --- |
| `tone_pure_65` | 100,0 | 100,0 | **0,0** (+230 cents) | 100,0 | 100,0 |
| `weak_fundamental_220` | 100,0 | **0,0** | 100,0 | 100,0 | 100,0 |
| `very_weak_fundamental_220` | 100,0 | **0,0** | **0,0** | 100,0 | **0,0** |
| `voice_over_noise_220` | 100,0 | 100,0 | 100,0 | 100,0 | 100,0 |
| `low_intensity_220` | 100,0 | 100,0 | 100,0 | 99,3 | 100,0 |
| `noise_white_40` (falso positivo) | 0,0 | **100,0** | **36,7** | 0,0 | 0,0 |
| `nonperiodic_burst` (falso positivo) | 0,0 | **100,0** | **47,1** | 0,0 | **33,3** |
| `tone_above_fmax_1046` (falso positivo) | 0,0 | **100,0** | **100,0** | **100,0** | **100,0** |

Contornos, transições e estabilidade:

| Detector | Vibrato: centro (cents) | Vibrato: residual p5–p95 (cents) | Glissando MAE (cents) | Ajuste 220 (s) | Ajuste 440 (s) | Saltos de oitava/s | Trocas de estado/s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `frontend-live` | −0,0 | **60,5** | **21,4** | 0,060 | 0,052 | 0,00 | 0,00 |
| `frontend-yin` | 0,4 | 22,5 | 7,1 | 0,060 | 0,052 | 0,00 | 0,00 |
| `aubio-yin` | 0,3 | 36,4 | 12,2 | 0,060 | 0,052 | 0,00 | 0,00 |
| `aubio-yinfft` | 0,7 | 2,2 | 1,2 | 0,051 | 0,055 | 0,00 | 0,00 |
| `praat-ac` | 0,1 | 2,5 | 0,1 | 0,060 | 0,052 | 0,11 | 0,00 |
| `librosa-pyin` | 0,7 | 15,6 | 2,8 | 0,060 | 0,052 | 0,00 | 0,00 |

Leitura dos números:

- O port do YIN do frontend acerta 100% dos quadros de pitch dentro de ±50 cents e nunca
  apresenta nota em silêncio, ruído ou fora da faixa. O p95 de 9,0 cents sobe para 24,8
  com o tracker, e o MAE do glissando sobe de 7,1 para 21,4 cents. A 1200 cents/s, isso
  corresponde a um atraso efetivo total de **~18 ms** no `frontend-live` (21,4 ÷ 1,2),
  sem achatar o vibrato.
- O aubio é 13–50× mais rápido por quadro, mas **não tem gate de faixa nem de
  periodicidade**: reporta nota em 100% dos ruídos (confiança ~0,13, que não é usada) e
  em 100% do tom acima de `fmax`. Sem uma camada própria de decisão, ele é pior que o
  detector atual, não melhor.
- Nos dois casos de fundamental fraca, `aubio-yin` e `aubio-yinfast` escolhem o 2º
  harmônico em 100% dos quadros (13,3% de erro de oitava no agregado); o `yinfft` acerta
  o caso fraco, mas erra o muito fraco. O YIN do frontend acerta os dois por causa da
  correção de subharmônico com Goertzel.
- `aubio-yinfft` falha em 65 Hz (+230 cents, 0% de acerto) porque o buffer de 1024
  amostras a 24 kHz tem resolução espectral de 23,4 Hz. Em sondagens isoladas, 2048
  amostras reduzem o erro para +78 cents e 4096 para +20 cents — ou seja, o método
  espectral precisaria de janelas de 85–170 ms para cobrir o registro grave, o que
  inviabiliza a latência do monitor.
- `aubio-yinfft` reporta confiança **0,0 em todos os sinais**, inclusive tons puros,
  nesta build. A confiança do `yinfft` não serve como gate.
- O Praat tem o menor erro da rodada (mediana 0,0 e p95 de 2,6 cents, 99,9% de acerto) e rejeita todo o ruído.
  Porém, com `pitch_ceiling=1000`, o tom de 1046,5 Hz é reportado como 523,25 Hz (erro de
  oitava na borda) e conta como falso positivo. Analisado janela a janela, ele perde os
  custos de continuidade entre quadros (ver seção 7).
- O pYIN acerta 93,4%: erra apenas o caso de fundamental muito fraca, não gera falsos
  positivos no ruído branco sintético e não produz saltos de oitava em fala real.
  Em compensação, é não causal: a latência é a duração do trecho, não 24 ms. O ruído
  real de baixa frequência é outro caso (seção 7.1).

## 7. Gravações reais (qualitativo)

Sem referência de F0, os números abaixo descrevem comportamento — nunca acurácia. As
gravações sintéticas estão em 22.050 Hz e foram analisadas na taxa nativa, sem
reamostragem.

| Arquivo | `frontend-live` tracking / uncertain | `aubio-yin` tracking, p95 F0, saltos | `praat-ac` tracking, p95 F0, saltos | `librosa-pyin` tracking, p95 F0, saltos |
| --- | --- | --- | --- | --- |
| `libri1.wav` (14,8 s) | 37,9% / 60,4% | 98,9%, 4819,5 Hz, 15 | 69,9%, 850,3 Hz, 3 | 63,5%, 107,4 Hz, 0 |
| `libri2.wav` (16,7 s) | 49,4% / 39,1% | 96,2%, 5033,7 Hz, 13 | 75,9%, 721,9 Hz, 12 | 67,6%, 194,8 Hz, 0 |
| `libri3.wav` (13,9 s) | 44,2% / 36,2% | 100,0%, 5658,8 Hz, 16 | 70,9%, 861,8 Hz, 16 | 69,8%, 369,8 Hz, 0 |
| `sustained_range_mono.wav` (22 s) | 73,1% / 10,2% | 82,0%, 1048,2 Hz | 82,5%, 987,8 Hz | 82,9%, 879,6 Hz |
| `transitions_a3_a4.wav` (3,5 s) | 100% tracking, 220,0–440,1 Hz | 100%, 220,0–440,1 Hz | 100%, 220,0–440,0 Hz | 100%, 219,9–439,8 Hz |
| `vibrato_a4.wav` (3 s) | 100% tracking, 428,7–451,8 Hz | 100%, 428,0–452,4 Hz | 100%, 427,9–452,4 Hz | 100%, 429,8–452,7 Hz |

- Em fala, o detector do frontend é conservador: 36–60% dos quadros ficam `uncertain`
  porque a periodicidade real da fala fica perto de 0,7, abaixo do limiar de entrada. O
  comportamento é o mesmo já documentado em `docs/10-avaliacao-pitch.md`; não é regressão
  desta PoC.
- O aubio "cobre" 96–100% da fala porque nunca diz não. O p95 de F0 chega a 5,7 kHz e
  ocorrem 12–16 saltos de oitava por arquivo — ele precisa de uma camada externa de
  faixa, confiança e continuidade que o binding Python não oferece.
- O Praat, sem contexto entre janelas, fica em 70–76% de vozeamento e chega a 16 saltos
  de oitava em fala. Seu resultado excelente na suite sintética não se transfere
  automaticamente para voz real.
- O pYIN é o mais estável em F0 real (zero saltos) e cobre mais quadros de fala que o
  detector atual, ao custo de ser offline.
- Nas fixtures sintéticas, todos acompanham o vibrato e o glissando; a diferença
  mensurável é o atraso do tracker do frontend e a suavização do aubio.

## 7.1 Gravação real de canto (usuário)

Em 01/12/2026 o usuário forneceu uma gravação de 27,86 s cantando algumas notas. O
arquivo original é `WhatsApp Audio 2026-12-01 at 22.05.40.aac` (AAC-LC, 44,1 kHz,
mono, ~99 kb/s); para a análise ele foi decodificado para WAV PCM 16 bits em
`evaluation/recordings/singing/singing_notes_2026-12-01.wav` (44,1 kHz, mono) e a
análise reamostra para 24 kHz. O WAV é o decode direto do AAC: contra o decode do
`ffmpeg`, a correlação é 1,00000 e a diferença máxima é de 1 LSB, então os
resultados abaixo valem para o AAC. A gravação não é versionada, como as demais
fixtures reais; a anotação
`research/pitch_benchmark/data/singing_annotations.json` é versionada.

A anotação tem 33 trechos estáveis (111–171 Hz, A2–F3), sete onsets de energia e
sete janelas de silêncio (RMS < -48 dBFS por pelo menos 250 ms). A referência de
cada nota é a **mediana entre pYIN e Praat** no mesmo trecho, não uma verdade
fundamental: o usuário não informou a partitura e pode ter cantado fora do
temperamento. Por isso, os erros de pYIN e Praat contra essa referência são
parcialmente circulares; a comparação mais informativa é a do frontend e do
aubio contra o consenso.

| Detector | Cobertura das notas % | Falso positivo no silêncio % | Fora da faixa % | Saltos de oitava | Erro mediano (cents) | Erro p95 (cents) |
| --- | --- | --- | --- | --- | --- | --- |
| `frontend-yin` | 96,6 | 0,0 | 0,0 | 0 | 1,8 | 5,5 |
| `frontend-live` | 96,6 | 0,0 | 0,0 | 0 | 1,6 | 6,4 |
| `aubio-yin` | 100,0 | 100,0 | 19,8 | 54 | 1,9 | 11,4 |
| `aubio-yinfft` | 100,0 | 99,0 | 4,4 | 41 | 5,4 | 13,2 |
| `aubio-yinfast` | 100,0 | 100,0 | 17,3 | 49 | 2,0 | 8,8 |
| `praat-ac` | 99,4 | 22,3 | 0,1 | 83 | 1,6 | 6,7 |
| `librosa-pyin` | 100,0 | 7,1 | 0,0 | 0 | 1,7 | 6,7 |

Reexecutando esta análise diretamente sobre o AAC decodificado, os números são
idênticos aos da tabela: `frontend-yin` e `frontend-live` em 96,6% de cobertura das
notas, 0,0% de falso positivo no silêncio e 0 saltos de oitava.

O tracker do frontend desloca a trilha em +1 quadro (12 ms), com MAE de 0,65 cents
no alinhamento. A latência até o primeiro tracking após a energia subir fica entre
32 e 332 ms (mediana ~190 ms); depois da correção de period doubling, o quadro de
32 ms (4,90 s) já traz a nota certa. Nos demais onsets a latência continua
128–332 ms, dominada pela subida física da periodicidade no ataque.

### Problemas citados, confirmados na gravação

1. **aubio não rejeita silêncio.** Em 100% dos quadros de silêncio ele reporta
   pitch. A confiança mediana cai de 0,98 nas notas para 0,42 no silêncio, mas o
   binding não usa esse valor como gate. Entre 9,16 e 9,44 s (RMS -52 dBFS) ele
   reporta 42–238 Hz; entre 24,4 e 24,9 s (RMS -54 dBFS), 47–136 Hz. Aplicar
   `confiança > 0,5` removeria parte do silêncio, mas não os quadros de borda com
   confiança 0,55–0,64.
2. **aubio não tem `fmin/fmax`.** 19,8% dos quadros em tracking ficam fora de
   65–1000 Hz; o máximo observado é **48.000 Hz** (Nyquist) em 4,90 s, e há
   8.602 Hz em 4,74 s. `aubio-yinfast` fica em 17,3% e `aubio-yinfft` em 4,4%
   (máximo 8.716 Hz). Nenhum outro detector causal chega perto disso.
3. **aubio salta oitavas.** São 54 saltos consecutivos (2,0/s) na gravação; 26
   ocorrem dentro dos trechos cantados. A causa é a mesma: sem faixa, sem gate de
   periodicidade e com confiança não calibrada, ele escolhe subharmônicos e
   harmônicos alternados.
4. **Praat em janelas isoladas perde continuidade.** Ele rejeita melhor que o
   aubio, mas ainda reporta pitch em 22,3% do silêncio (ex.: 122/108 Hz em
   9,19–9,22 s; 67–107 Hz em 24,61–24,89 s) e produz 83 saltos de oitava. O
   resultado sintético de 99,9% de acerto não se transfere para a análise por
   janela.
5. **pYIN não é imune a ruído real.** Ele rejeitou o ruído branco sintético, mas
   aceita o hum de 65–78 Hz do silêncio em 7,1% dos quadros (0,08–0,14 s,
   10,72–10,90 s, 24,61–24,78 s). O ruído branco da suite não modela esse ruído
   de baixa frequência; um gate de energia/periodicidade continua necessário no
   fluxo offline.
6. **O tracker adiciona 12 ms, não 18 ms.** No glissando sintético de 1200 cents/s
   o atraso efetivo era ~18 ms; nesta gravação, o alinhamento cruzado entre
   `frontend-yin` e `frontend-live` dá +1 quadro = 12 ms, com MAE de 0,65 cents.
   O tracker **não achata** o vibrato desta gravação: as dispersões p5–p95 do YIN
   cru e do tracker ficam dentro de ~10 cents nos trechos longos. O residual de
   60 cents do caso sintético de 5,5 Hz é um pior caso de modulação rápida, não
   uma constante do algoritmo.
7. **Subharmônico de onset (corrigido).** Em 2 dos 7 onsets (4,93 s e 11,34 s) o YIN
   cru emitia um quadro em 67/72 Hz — metade da nota anotada (131,6/143,0 Hz) —
   antes de voltar à oitava certa. É **period doubling no ataque**, não fundamental
   fraca: H1 ≥ H2 em todos os 33 trechos (mediana ~+6 dB), e o candidato grave não
   tem pico espectral próprio. A correção está descrita na seção 7.2.
8. **O onset sintético era otimista.** O `settle` de ~60 ms nos tons sintéticos
   virou 128–332 ms na voz real, porque a periodicidade sobe devagar no ataque. O
   monitor precisa desse tempo para confirmar a nota; não é atraso de CPU. Testar
   janelas de 28, 32, 36, 40 e 44 ms não reduziu o tempo até a primeira nota
   correta (mediana 278–284 ms contra a referência anotada) e piorou os saltos de
   oitava, então a janela de 48 ms foi mantida.

### 7.2 Correção do period doubling no ataque

O YIN escolhe o vale mais periódico da CMNDF. No ataque, a forma de onda pode
repetir a cada dois períodos e o vale em 2T fica ~0,07–0,10 mais periódico que o
vale em T, então o detector reporta metade da frequência. A correção procura o vale
em T/2 (o dobro da frequência) e só troca quando **todas** as evidências apontam
para period doubling:

- o vale em T/2 está acima do limiar de saída (`EXIT_PERIODICITY`) e a menos de 0,1
  do vale escolhido em periodicidade;
- a energia em 2f é pelo menos 5% da energia em f (reaproveita o critério do
  subharmônico);
- o candidato em f **não** é um pico espectral (`peakRatio < 2`), mas 2f é
  (`peakRatio ≥ 2`);
- o terceiro harmônico de f é fraco (magnitude em 3f < 18% da magnitude em 2f).

O último critério separa period doubling de nota grave real com fundamental fraca:
uma nota legítima mantém a série harmônica (3f audível), enquanto o candidato falso
não tem 3f. Nos dois ataques reais o critério vale 0,054 e 0,116; em notas graves
sintéticas com fundamental fraca, 0,247–0,303. A busca descendente de subharmônico
que já existia continua ativa, mas não desfaz a correção: em 4,93 s a razão de
magnitude é 0,078, porém `peakRatio` em 66 Hz é 1,06 (< 2); em 11,34 s a razão é
0,049 (< 0,05).

Comparação antes/depois na gravação anotada:

| Métrica (`frontend-yin`) | Antes | Depois |
| --- | --- | --- |
| Saltos de oitava | 2 | 0 |
| Subharmônicos de onset | 2 | 0 |
| Onsets com metade da nota | 2 (4,93 s e 11,34 s) | 0 |
| Cobertura das notas % | 96,6 | 96,6 |
| Erro mediano / p95 (cents) | 1,8 / 5,8 | 1,8 / 5,5 |
| Silêncio / fora da faixa % | 0,0 / 0,0 | 0,0 / 0,0 |
| Primeiro quadro do onset de 4,90 s | 67 Hz (errado) | 132,6 Hz (certo) |
| Primeiro quadro do onset de 11,15 s | 72 Hz (errado) | 143,9 Hz (certo) |

Notas graves legítimas (65, 73, 82, 98 e 110 Hz, inclusive com fundamental 10–20 dB
abaixo do segundo harmônico) continuam na fundamental, sem nenhum quadro na oitava
acima. Tons puros perto do limite inferior também não são afetados, porque neles o
candidato grave é um pico espectral de verdade.

A regra é testada nas duas implementações: `frontend/tests/liveDetection.test.mjs`
(evidência medida nos dois ataques reais, ataque sintético com envelope em 2T e
notas graves com fundamental fraca) e `backend/tests/test_singing_benchmark.py`
(gravação real, sem `xfail`). O porte Python e o TypeScript precisam continuar
equivalentes; qualquer ajuste de limiar deve ser aplicado nos dois.

### O que a gravação muda nas conclusões

- O ranking da suite sintética se mantém: o YIN do frontend é o melhor causal, o
  Praat é preciso mas perde continuidade, o pYIN é o mais estável e o aubio é o
  mais rápido e o menos confiável sem uma camada externa.
- A gravação adiciona dois modos de falha que a suite não cobria: period doubling
  no ataque (frontend/aubio) e hum de baixa frequência aceito pelo pYIN. O period
  doubling do frontend foi corrigido; o aubio continua com o problema.
- O erro mediano do frontend contra o consenso é 1,8 cents e o p95 é 5,5 cents;
  não há erro de oitava sustentado nem nos ataques.
- O `frontend-live` também tem 0 saltos e 0 subharmônicos, porque agora recebe o
  quadro de ataque já corrigido.
- A latência de 12 ms do tracker é pequena comparada aos 24 ms da janela, mas o
  onset de 128–332 ms domina a percepção de resposta ao vivo; a correção elimina o
  quadro errado, não o tempo físico de subida da periodicidade.

## 8. Pontos fortes e limitações por detector

| Detector | Pontos fortes | Limitações |
| --- | --- | --- |
| `frontend-yin` | Melhor acurácia da suite e da gravação real (96,6% das notas, 0% de falso positivo, p95 5,5 cents); correção de subharmônico e de period doubling no ataque; piso de ruído adaptativo; sem dependências. | Onset real de 128–332 ms (física do ataque); p95 de 9,0 cents na suite (24,8 com o tracker); a correção de period doubling depende de energia em 3f abaixo de 18% de 2f, então uma voz com 3f muito fraco ainda pode enganar; manter o porte em dois lugares (TS e Python) é risco de divergência. |
| `frontend-live` | Mesma acurácia; suaviza jitter e evita saltos de oitava; 12 ms de atraso real (1 quadro) e sem achatamento mensurável do vibrato nesta gravação. | Residual de vibrato de 60 cents no pior caso sintético de 5,5 Hz; adiciona atraso em transições. |
| `aubio-yin` / `yinfast` | Muito rápido (0,04–0,08 ms/quadro); preciso em tons; streaming nativo. | Sem `fmin/fmax` (19,8% fora da faixa; máximo 48 kHz); 100% de falso positivo no silêncio real; 54 saltos de oitava; erro de oitava com fundamental fraca; confiança não calibrada. |
| `aubio-yinfft` | Mais rápido; melhor em contornos (residual 2,2 cents). | Confidence sempre 0 nesta build; falha em 65 Hz com janela de 48 ms; 99% de falso positivo no silêncio real; 4,4% fora da faixa (máx. 8.716 Hz). |
| `praat-ac` | Melhor precisão (p95 2,6 cents na suite); boa decisão de vozeamento. | GPL; API de arquivo inteiro; por janela perde continuidade (22,3% de falso positivo no silêncio real; 83 saltos); erro de oitava na borda superior. |
| `librosa-pyin` | Boa acurácia; continuidade temporal; zero saltos em fala e na gravação real. | Não causal; 8 ms/quadro amortizado com o enquadramento de 48 ms (mais com o enquadramento nativo 2048/256); aceita hum de 65–78 Hz no silêncio (7,1%); confiança não calibrada. |

## 9. Arquitetura futura: A (Python em tempo real) vs B (navegador/WASM)

Nenhuma das duas foi implementada; a comparação é sobre custo, latência e licença.

| Critério | A — backend Python via WebSocket | B — navegador/WASM/JS |
| --- | --- | --- |
| Latência adicional | RTT da rede + buffering do servidor | Nenhuma além do processamento local |
| Custo de servidor | CPU por sessão (0,02–8 ms/quadro, conforme o detector) | Zero; escala com o cliente |
| Privacidade | Áudio bruto sai do dispositivo | Áudio nunca sai do dispositivo |
| Offline | Não | Sim |
| Bibliotecas disponíveis | aubio, Praat, librosa, TorchCrepe, Essentia (se licença permitir) | aubio (Emscripten), CREPE (ONNX/TF.js), swift-f0 (ONNX Runtime Web); Praat não tem port prático |
| Atualização do algoritmo | Uma implantação | Depende de cache/bundle do cliente |
| Paridade com o detector atual | Reimplementar/portar o YIN (já feito nesta PoC) | Reaproveita o YIN existente |
| Licença | aubio/Praat são GPL-3.0; Essentia é AGPL | Mesmo problema ao embarcar binários GPL/AGPL |
| Bundle | Nenhum | aubio ~centenas de KB; modelos neurais vários MB |

Orçamento de latência observado: a janela de 48 ms já impõe 24 ms de atraso de algoritmo;
o YIN leva 1,08 ms e o aubio 0,08 ms por quadro. Em rede local, A acrescenta ~1 ms de
RTT; em rede remota, 30–100 ms, o que domina o orçamento e é perceptível em tempo real.
Para canto, o atraso do tracker (12 ms nesta gravação; 18 ms no pior caso sintético) é
comparável ao do transporte local e precisa ser tratado antes de qualquer migração.

## 10. Recomendação

1. **Não substituir o detector ao vivo nesta etapa.** O YIN do frontend tem a melhor
   acurácia da suite e da gravação real, rejeita ruído e fora da faixa e não adiciona
   dependência GPL. O aubio só se aproxima depois de receber faixa, gate de confiança e
   correção de subharmônico — ou seja, depois de reimplementar o que o frontend já faz,
   com pior comportamento em ruído.
2. **Investigar o tracker para canto.** O filtro de mediana de 4 quadros adiciona 12 ms
   nesta gravação (18 ms no pior caso sintético) e eleva o residual de vibrato de 22
   para 60 cents apenas no caso de modulação rápida (5,5 Hz). Se o produto precisa
   exibir vibrato, reduzir a janela do filtro ou aplicar a mediana apenas ao estado, não
   à frequência.
3. **Corrigir o subharmônico de onset no YIN (feito nesta rodada).** Em 2 de 7
   onsets o detector emitia um quadro em metade da nota antes de corrigir. A correção
   foi aplicada no estimador, com evidência espectral (seção 7.2), e não como um
   limiar de confiança mais alto; o tracker continua apenas como segunda camada.
4. **Manter o pYIN offline como referência de continuidade, com gate de energia.** Ele
   não gera saltos de oitava, mas aceita o hum de 65–78 Hz do silêncio em 7,1% dos
   quadros. O fluxo offline deve aplicar um piso de energia antes de aceitar `voiced`.
5. **Se houver apetite para melhorar voz cantada real, avaliar CREPE/TorchCrepe ou
   swift-f0 no backend, offline.** São as únicas alternativas com potencial de superar o
   YIN em ruído e vozeamento; exigem corpus rotulado e decisão de licença (MIT, mas com
   PyTorch/ONNX no runtime). Nesta rodada não foram instalados por custo e escopo.
6. **Descartar Essentia e pyWorld** até haver wheel Windows para Python 3.12 e uma decisão
   sobre AGPL.
7. **Usar o Praat apenas como referência de validação offline**, não como detector de
   produção: GPL, API de arquivo inteiro e perda de continuidade em janelas isoladas.

## 11. Passos de migração (se aprovada)

1. Construir um corpus de canto rotulado (≥20 min, várias vozes, com e sem ruído) e
   anotar F0 com Praat/pYIN, revisando manualmente os trechos duvidosos.
2. Adicionar o corpus ao `research/pitch_benchmark` como fixtures com referência e
   congelar os limiares atuais como linha de base (`Acerto ≤50c`, falso positivo em
   ruído, p95 de latência). A gravação desta rodada já está em
   `evaluation/recordings/singing/` e `tests/test_singing_benchmark.py` cobre os casos
   reais; ela não é versionada, então os testes pulam quando o arquivo não existe.
3. Decidir a licença antes de instalar qualquer dependência: GPL (aubio/Praat) e AGPL
   (Essentia) não entram no runtime sem aprovação explícita.
4. Se a escolha for a arquitetura A, expor o detector atrás do mesmo contrato
   (`state`, `frame { timeSeconds, confidence, voiced, frequencyHz }`, `rawHz`) e manter
   o YIN do frontend como fallback.
5. Se a escolha for a arquitetura B, começar por um spike de aubio em Emscripten ou
   swift-f0 em ONNX Runtime Web, medindo bundle, latência e paridade numérica.
6. Só promover o novo detector quando ele superar a linha de base em acerto e em falso
   positivo, sem piorar o p95 de latência. O critério de onset deve incluir a taxa de
   subharmônicos de ataque (hoje 0 de 7) e a latência de 128–332 ms, não só o erro em
   regime permanente.

## 12. Reprodução

```bash
cd backend

# Dependências opcionais (aubio compila da fonte; Parselmouth vem em wheel)
uv sync --extra benchmark

# Disponibilidade dos detectores
uv run python -m research.pitch_benchmark --list-detectors

# Suite sintética completa (console)
uv run python -m research.pitch_benchmark

# Relatórios completos
uv run python -m research.pitch_benchmark \
  --json bench.json --markdown bench.md

# Gravações reais, sem referência
uv run python -m research.pitch_benchmark \
  --fixtures-dir evaluation/recordings --markdown fixtures.md

# Gravação de canto com anotação (o WAV não é versionado)
uv run python -m research.pitch_benchmark.real_audio \
  --audio evaluation/recordings/singing/singing_notes_2026-12-01.wav \
  --json singing.json --markdown singing.md

# Testes da PoC
uv run pytest tests/test_pitch_benchmark.py tests/test_singing_benchmark.py
```

Sem `--extra benchmark`, aubio e Praat aparecem como indisponíveis e o restante da suite
continua funcionando. O JSON inclui os quadros por caso; use `--no-frames` para reduzir o
arquivo.

## 13. Limitações do estudo

- A suite sintética é harmônica e determinística; ela não substitui voz cantada real. Os
  casos de "voz" são pilhas de 8 harmônicos com decaimento 1/n, sem formantes, jitter,
  shimmer ou consoantes.
- O Praat foi usado fora do seu modo natural (janelas isoladas), o que penaliza a
  continuidade e superestima o erro de oitava em fala.
- O aubio foi configurado com `set_silence(-70)`; o padrão `-50` silenciaria mais ruído e
  também notas baixas. A diferença é uma escolha de configuração, não uma propriedade do
  algoritmo.
- O `yinfft`/`yinfast` usam 1024 amostras por exigência de potência de 2; não é um
  enquadramento idêntico ao dos demais.
- Latência é medida como CPU por quadro em um único processo; não inclui fila do
  AudioWorklet, IPC do worker, rede ou renderização.
- Há uma gravação real (seção 7.1), mas é uma única voz masculina, 27,86 s, 111–171 Hz,
  sem partitura. A referência é o consenso pYIN/Praat, não ground truth; os erros de pYIN
  e Praat contra ela são parcialmente circulares.
- A gravação foi capturada por WhatsApp (AAC) e convertida para WAV; o codec e o ruído de
  sala fazem parte do sinal e não foram removidos. A avaliação com várias vozes e
  anotação manual continua pendente (T1.15).

## 14. Fontes

- aubio — manual do módulo Python e métodos de pitch:
  <https://aubio.org/manual/latest/python_module.html>
- aubio — repositório e licença GPL-3.0-or-later:
  <https://github.com/aubio/aubio>
- Parselmouth — referência da API (`Sound.to_pitch_ac`):
  <https://parselmouth.readthedocs.io/en/stable/api_reference.html>
- Praat — manual de análise de pitch:
  <https://www.fon.hum.uva.nl/praat/manual/Sound__To_Pitch__ac____.html>
- Librosa — `librosa.pyin`:
  <https://librosa.org/doc/latest/generated/librosa.pyin.html>
- Mauch & Dixon (2014), pYIN:
  <https://doi.org/10.1109/ICASSP.2014.6853678>
- TorchCrepe:
  <https://github.com/marl/crepe>
- Essentia — wheels e licença AGPL:
  <https://essentia.upf.edu/installing.html>
- pyWorld:
  <https://github.com/JeremyCCHsu/Python-Wrapper-for-World-Vocoder>
- swift-f0:
  <https://pypi.org/project/swift-f0/>
- Implementação de referência do YIN:
  <http://audition.ens.fr/adc/pdf/2002_JASA_YIN.pdf>
