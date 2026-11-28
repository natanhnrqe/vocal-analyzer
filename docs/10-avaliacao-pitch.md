# 10 — Avaliação do estimador pYIN

Este documento consolida o ambiente de avaliação de pitch e os resultados medidos em
28/11/2026 com `librosa.pyin` 0.11.0, NumPy 2.5.5 e Python 3.12.13 (Windows). Nenhum
número aqui é estimativa: todos vêm de execuções dos comandos listados na seção 8.

## 1. Objetivo e escopo

- Validar o estimador contra referências conhecidas antes da segmentação de notas.
- Investigar o erro de oitava observado acima de ~950 Hz.
- Medir comportamento em vibração e transições entre notas.
- Estabelecer um procedimento para gravações reais de voz — **ainda sem** amostras de
  canto do usuário; a avaliação de precisão em voz cantada permanece pendente (T1.15).

Fora de escopo: segmentação, piano roll, endpoint HTTP, CREPE/PyTorch.

## 2. Ambiente

| Componente | Descrição |
| --- | --- |
| `backend/evaluation/manifest.py` | Carga e validação do manifesto JSON de referências. |
| `backend/evaluation/audio.py` | Leitura WAV mono/estéreo, reamostragem para a taxa de análise. |
| `backend/evaluation/runner.py` | Métricas por nota, transições, agregação e modo qualitativo. |
| `backend/evaluation/report.py` | Saída JSON e Markdown. |
| `backend/evaluation/synthetic.py` | Gera fixtures sintéticas "voz-like" e o manifesto. |
| `backend/evaluation/fetch_librispeech.py` | Baixa fala real (LibriSpeech, CC BY 4.0). |
| `backend/evaluation/cli.py` | Ponto de entrada (`python -m evaluation.cli`). |

Configuração de análise: 22.050 Hz, `frame_length` 2048 (~93 ms), `hop_length` 256
(~11,6 ms), `fmin` 65 Hz, resolução 0,1 semitom, downmix estéreo pela média dos canais.

Regras de cálculo: erros em cents consideram apenas frames vozeados; frames sem pitch
entram nas taxas de vozeamento; as janelas das notas são aparadas em 50 ms nas pontas;
"ajuste" é o tempo do início da nota até o primeiro frame dentro de ±50 cents.

## 3. Dados utilizados

| Dataset | Natureza | Referência | Uso |
| --- | --- | --- | --- |
| Fixtures sintéticas (`evaluation/synthetic`) | Empilhamento harmônico com decaimento 1/n ("voz-like", **não** é voz humana) | Exata (frequência conhecida) | Precisão, oitava, vibrato, transições |
| LibriSpeech `libri1/2/3` | Fala humana real, mono, CC BY 4.0 | Nenhuma | Checagem qualitativa (vozeamento, oitava, confiança) |
| Gravações de canto do usuário | Voz humana real | A definir (afinador calibrado) | **Pendente** — procedimento em `backend/evaluation/README.md` |

Fixtures sintéticas: E2, A2, C3, A3, C4, A4, A5, B5, C6 sustentados (2 s, pausas de 0,5 s)
em mono e estéreo; A4 com vibrato de 50 cents a 5,5 Hz; transição A3 → glissando de 0,5 s
→ A4.

## 4. Resultados — configuração padrão (`fmax=1000`)

Agregado das 21 notas avaliadas (3.437 frames em janelas de nota):

| Métrica | Valor |
| --- | --- |
| Erro médio absoluto | 230,3 cents (dominado por B5/C6) |
| Taxa de erro de oitava | 19,1% (656 de 3.437 frames) |
| Frames sem pitch dentro das notas | 0 de 3.437 |

Por nota (mono e estéreo; valores idênticos entre os dois):

| Nota | Ref (Hz) | Erro médio (cents) | Erro de oitava | Ajuste (s) |
| --- | --- | --- | --- | --- |
| E2 | 82,41 | 0,9 | 0% | 0,000 |
| A2 | 110,00 | 0,8 | 0% | 0,008 |
| C3 | 130,81 | 0,8 | 0% | 0,004 |
| A3 | 220,00 | 0,8 | 0% | 0,000 |
| C4 | 261,63 | 0,8 | 0% | 0,008 |
| A4 | 440,00 | 0,8 | 0% | 0,004 |
| A5 | 880,00 | 0,8 | 0% | 0,000 |
| **B5** | 987,77 | **1200,8** | **100%** | nunca ajusta |
| **C6** | 1046,50 | **1200,8** | **100%** | nunca ajusta |

O erro de B5/C6 é exatamente uma oitava abaixo, em 100% dos frames, nas duas gravações
(mono e estéreo) — causa raiz na seção 6.

## 5. Resultados — `fmax=1200` (faixa estendida)

Mesmo manifesto, com `--fmax 1200`:

| Métrica | Valor |
| --- | --- |
| Erro médio absoluto | 1,7 cent |
| Taxa de erro de oitava | 0,0% (0 frames) |
| B5 / C6 | 0,8 cent cada, ajuste ≤ 0,008 s |

Todas as notas de E2 a C6 ficam dentro de 1 cent. O custo: mais falsos vozeados em ruído
(seção 6). O padrão permanece 1000 Hz; a faixa estendida é configuração explícita.

### 5.1 Vibrato (A4, 50 cents, 5,5 Hz)

| Métrica | Valor |
| --- | --- |
| Frames vozeados | 250/250 |
| Erro do centro | −0,8 cent |
| Extensão medida (meia amplitude p5–p95) | 30,0 cents |
| Profundidade esperada | 50 cents |

O estimador rastreia o vibrato, mas a janela de ~93 ms amortecem a amplitude: 50 cents
aparecem como ~30 cents. Para medir vibrato de verdade será preciso janela menor ou
interpolação do contorno — registrado como limitação, não como falha de afinação.

### 5.2 Transições

| Trecho | Frames | Vozeados | Saltos de oitava |
| --- | --- | --- | --- |
| Pausas de 0,5 s entre notas (16 trechos) | 43 cada | 5–7 (bordas da janela) | 0 |
| Glissando A3→A4 de 0,5 s | 43 | 43 | 0 |

O glissando é rastreado frame a frame, sem dobramento. Nas pausas, 5–7 frames nas bordas
ficam vozeados por causa do espalhamento da janela de ~93 ms — dado importante para a
segmentação: haverá "rabinhos" vozeados invadindo silêncios de até ~100 ms.

## 6. Investigação do erro de oitava acima de ~950 Hz

**Causa raiz.** O YIN procura o primeiro mínimo da função de diferença a partir de
`sr / fmax`. Com `fmax=1000` Hz e taxa 22.050 Hz, a busca começa no período de ~22
amostras. Em 987,77 Hz o período real (22,3 amostras) está a menos de um período da
borda; o mínimo cai fora da janela de busca e o pYIN escolhe o segundo mínimo
(44,6 amostras) — exatamente metade da frequência. Não é ruído nem ambiguidade
harmônica: é a borda da busca.

**Evidência** (senoides puras; mediana dos frames centrais):

| `fmax_hz` | 987,77 Hz (B5) | 1046,5 Hz (C6) | 1100 Hz | Falsos vozeados em ruído branco* |
| --- | --- | --- | --- | --- |
| 1000 | −1200,8 cents | −1200,8 cents | −1197,1 cents | ~6% (pico ~30%) |
| 1020 | −0,8 cent | −1200,8 cents | — | ~6% |
| 1080 | −0,8 cent | −0,8 cent | — | ~10% |
| 1200 | −0,8 cent | −0,8 cent | +2,9 cents | ~12% (pico ~32%) |

\* Média sobre 5 sementes de ruído branco (0,2 de amplitude, 0,5 s); com `fmax=1000` o
teste de ruído da suíte passa, com `fmax=1200` a mesma semente sobe a 36% de frames
vozeados — o trade-off é real.

**Conclusões.**

1. O erro de oitava é controlado pela margem entre a maior F0 esperada e `fmax`; a
   regra prática é manter ~15% de margem (1200 Hz para cobrir C6).
2. Aumentar `fmax` globalmente degrada a rejeição de ruído. Por isso o padrão permanece
   1000 Hz e a faixa aguda usa configuração explícita (`--fmax 1200`).
3. O comportamento na borda está travado por testes de regressão
   (`test_fmax_too_close_to_f0_causes_octave_down`, `test_extended_fmax_covers_soprano_range_without_octave_error`).

## 7. Fala humana real (qualitativo, sem referência)

Três amostras de fala do LibriSpeech (CC BY 4.0), convertidas para WAV mono 22.050 Hz:

| Amostra | Duração | Frames | Vozeados | F0 mediana | p5–p95 | Saltos de oitava | Conf. média | Vozeados com conf ≥ 0,5 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| libri1 | 14,8 s | 1279 | 74,8% | 77,7 Hz | 65,0–114,0 | 0 | 0,084 | 3,0% |
| libri2 | 16,7 s | 1443 | 74,0% | 144,2 Hz | 115,1–195,5 | 0 | 0,156 | 10,7% |
| libri3 | 13,9 s | 1199 | 75,7% | 202,8 Hz | 65,0–374,8 | 0 | 0,165 | 12,4% |

Leituras importantes:

- **Zero saltos de oitava** entre janelas adjacentes nas três amostras — o pYIN é
  estável em fala contínua.
- **O flag `voiced` do pYIN é otimista**: marca ~75% dos frames, mas a confiança mediana
  é ~0,01–0,02. Aplicando limiar de confiança, o vozeamento "confiável" despenca
  (conf ≥ 0,1: 23–36%; ≥ 0,3: 10–23%; ≥ 0,5: 3–12%; ≥ 0,7: 0,5–5%).
- O p5 em exatamente 65,0 Hz (o `fmin`) em duas amostras indica que parte dos frames
  "vozeados" graves é artefato de borda em trechos não periódicos.
- **Não é avaliação de precisão**: fala não tem referência de F0 aqui. Serve para
  calibrar expectativas de vozeamento e estabilidade, não para prometer acurácia.

## 8. Como reproduzir

```console
cd backend

# 1. Gerar fixtures sintéticas (WAVs em evaluation/recordings/synthetic, não versionados)
uv run python -m evaluation.synthetic

# 2. Avaliar com o padrão (fmax=1000)
uv run python -m evaluation.cli --manifest evaluation/manifests/synthetic.json \
    --json evaluation/results/synthetic-fmax1000.json \
    --markdown evaluation/results/synthetic-fmax1000.md

# 3. Avaliar a faixa estendida
uv run python -m evaluation.cli --manifest evaluation/manifests/synthetic.json \
    --fmax 1200 \
    --json evaluation/results/synthetic-fmax1200.json \
    --markdown evaluation/results/synthetic-fmax1200.md

# 4. Fala real (requer rede na primeira execução)
uv run python -m evaluation.fetch_librispeech
uv run python -m evaluation.cli --manifest evaluation/manifests/librispeech.json \
    --json evaluation/results/librispeech-qualitative.json
```

Os WAVs e os JSON/Markdown em `evaluation/results/` não são versionados; os números
consolidados vivem neste documento.

## 9. Problemas identificados

1. **Borda de busca em `fmax`** (seção 6): B5/C6 saem uma oitava abaixo com o padrão.
2. **Trade-off `fmax` × ruído**: margem maior para notas agudas aumenta falsos vozeados
   em ruído branco (6% → 12% na média; 36% na pior semente testada).
3. **Flag `voiced` do pYIN é otimista em fala real**: ~75% de frames marcados com
   confiança mediana ~0,01; limiar de confiança reduz o vozeamento a 3–12%.
4. **Espalhamento da janela (~93 ms)**: bordas de silêncio ficam vozeadas (5–7 frames
   por pausa de 0,5 s) e o vibrato é amortecido (50 cents → ~30).
5. **Sem avaliação em canto**: fixtures são harmônicos puros; LibriSpeech é fala. A
   precisão em voz cantada permanece não medida (T1.15).

## 10. Ajustes possíveis no pYIN (e por que não foram aplicados agora)

| Ajuste | Ganho esperado | Custo/risco | Decisão |
| --- | --- | --- | --- |
| `fmax_hz=1200` como padrão | Cobre C6 sem erro de oitava | +6 pts de falsos vozeados em ruído; afrouxa rejeição | **Adiado** — fica como configuração explícita |
| Busca adaptativa de `fmax` (reexecutar com fmax maior quando a F0 estimada fica perto do topo) | Corrige a borda sem degradar ruído | Passo extra de complexidade; precisa de gating por confiança | Proposto para T1.8 |
| Pós-processamento de oitava (consistência temporal/suporte harmônico) | Corrige oitavas isoladas | Já previsto no roadmap (T1.8); depende de voz real | Mantido no roadmap |
| Limiar de confiança no `voiced` | Reduz falsos vozeados em fala | Cortaria 65–97% dos frames vozeados; precisa de dados de canto para calibrar | **Não aplicar agora** (ajuste cego) |
| Janela menor para vibrato | Mede vibrato real | Piora graves (menos períodos) | Reavaliar com dados reais |

Nenhum desses ajustes foi aplicado "para teste passar": o comportamento na borda ficou
travado por testes e documentado; o padrão não mudou sem evidência de que o ganho
supera o custo em ruído.

## 11. Prontidão do estimador para a segmentação

**Recomendação: não iniciar a segmentação com o dataset atual.** O estimador está pronto
para um *protótipo* de segmentação, mas faltam evidências para travar parâmetros:

**A favor (evidências):**

- Precisão excelente onde a faixa é válida: ≤ 0,9 cent de E2 a A5, zero erro de oitava,
  100% de vozeamento em notas sustentadas, ajuste de onset ≤ 9 ms.
- Zero saltos de oitava entre janelas adjacentes em fala real (3 amostras) e no
  glissando sintético.
- Transições legato são rastreadas sem dobramento.

**Contra (riscos para a segmentação):**

- B5/C6 falham sistematicamente com o padrão — qualquer segmentador herdaria o erro.
- O flag `voiced` é otimista em fala real; sem política de confiança, a segmentação
  geraria notas espúrias em ruído e consoantes.
- Bordas de janela invadem silêncios em ~100 ms — o segmentador precisará de histerese
  com duração mínima maior que isso.
- Nenhuma medição em voz cantada sustentada (o caso de uso do produto).

**Próximo passo recomendado (em ordem):**

1. Gravar o conjunto mínimo do procedimento (`backend/evaluation/README.md`): 6–9 notas
   sustentadas por região (grave/média/aguda), 1 vibrato e 1 transição, com referência
   de afinador — e rodar a avaliação com `--fmax 1200`.
2. Com esses dados, decidir a política de confiança (limiar + duração mínima) e só
   então implementar a segmentação (T1.9) sobre `PitchFrame`.
3. Em paralelo, tratar a borda de `fmax` (T1.8) com busca adaptativa ou
   pós-processamento, se as gravações agudas confirmarem o problema.
