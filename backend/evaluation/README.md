# Avaliação do estimador de pitch

Ambiente reproduzível para medir o comportamento de `app.audio_engine.pitch`
contra referências conhecidas. Não é parte da API e não substitui a avaliação
em dataset anotado (T1.15).

## Estrutura

```
backend/evaluation/
├── manifests/          # JSONs versionados com referências
├── recordings/         # WAVs locais — NÃO versionados
│   ├── synthetic/      # gerados por evaluation.synthetic
│   └── librispeech/    # baixados por evaluation.fetch_librispeech
├── results/            # saídas JSON/Markdown — NÃO versionadas
├── manifest.py         # carga e validação do manifesto
├── audio.py            # leitura WAV (mono/estéreo) e reamostragem
├── runner.py           # cálculo das métricas
├── report.py           # serialização JSON/Markdown
├── synthetic.py        # gravações sintéticas de referência
├── fetch_librispeech.py# amostras reais de fala (qualitativas)
└── cli.py              # ponto de entrada
```

Os arquivos de áudio ficam fora do controle de versão por conterem voz pessoal
ou serem regeneráveis. `recordings/.gitkeep` mantém o diretório no repositório.

## Procedimento para gravações reais (voz humana)

1. **Ambiente**: sala silenciosa, microfone sempre na mesma posição, sem
   processamento (sem reverb, compressor ou normalização).
2. **O que gravar**: notas isoladas e sustentadas de 2 a 4 segundos, uma nota
   por arquivo, em três regiões:
   - grave (ex.: E2, A2, C3),
   - média (ex.: A3, C4, A4),
   - aguda (ex.: A5, B5, C6 — conforme o alcance da voz).
3. **Tom de referência**: determine a frequência com afinador calibrado
   (A4 = 440 Hz, temperado). Registre o valor medido, não o nominal.
4. **Vibrato**: uma take de A4 com vibrato natural; anote profundidade
   aproximada (cents) e taxa (Hz) se conhecidas.
5. **Transições**: uma take com duas notas ligadas (legato) ou com pausa curta
   entre elas; as janelas estáveis entram como notas, o trecho entre elas é
   avaliado como transição.
6. **Formato**: WAV PCM 16 ou 24 bits, 44,1/48 kHz, mono ou estéreo. O
   avaliador reamostra para 22.050 Hz e aplica downmix pela média dos canais.
7. **Nomenclatura**: `<voz>-<nota>-<take>.wav` (ex.: `f1-a2-01.wav`).
8. **Privacidade**: não versione os áudios. Use `evaluation/recordings/`
   (ignorado pelo Git) e compartilhe apenas resultados agregados.

## Manifesto

Edite um JSON em `evaluation/manifests/` (veja `synthetic.json` como modelo).
Campos por nota:

| Campo | Obrigatório | Significado |
| --- | --- | --- |
| `start_seconds` / `end_seconds` | sim | Janela estável da nota, medida no editor de áudio. |
| `frequency_hz` | sim | Frequência de referência medida (Hz). |
| `label` | sim | Identificador único na gravação (ex.: `A4`). |
| `kind` | não | `sustained` (padrão) ou `vibrato`. |
| `vibrato_depth_cents` / `vibrato_rate_hz` | para vibrato | Parâmetros esperados do vibrato. |

Gravações sem `notes` são avaliadas qualitativamente (vozeamento, saltos de
oitava, confiança, faixa de F0) — útil para fala real sem anotação.

## Execução

```console
# Dataset sintético (gera WAVs + manifesto; não versiona os WAVs)
uv run python -m evaluation.synthetic

# Avaliação com a configuração padrão (fmax=1000 Hz)
uv run python -m evaluation.cli --manifest evaluation/manifests/synthetic.json \
    --json evaluation/results/synthetic-fmax1000.json \
    --markdown evaluation/results/synthetic-fmax1000.md

# Avaliação da faixa aguda com margem estendida
uv run python -m evaluation.cli --manifest evaluation/manifests/synthetic.json \
    --fmax 1200 \
    --json evaluation/results/synthetic-fmax1200.json \
    --markdown evaluation/results/synthetic-fmax1200.md

# Fala humana real (baixa amostras LibriSpeech; requer rede na 1ª vez)
uv run python -m evaluation.fetch_librispeech
uv run python -m evaluation.cli --manifest evaluation/manifests/librispeech.json \
    --json evaluation/results/librispeech-qualitative.json
```

O resumo vai para o stdout; os arquivos em `--json`/`--markdown` contêm o
relatório completo (por nota, por transição e agregado).

## Como ler os resultados

- **Erro médio absoluto (cents)**: média dos desvios nos frames vozeados.
- **p95 (cents)**: desvio que 95% dos frames não ultrapassam; revela caudas.
- **Erro de oitava (%)**: frames com desvio ≈ ±1200 cents entre os vozeados.
- **Frames vozeados / sem pitch**: dentro das janelas das notas, após aparar
  50 ms em cada borda (janela de análise ~93 ms).
- **Ajuste (s)**: tempo do início da nota até o primeiro frame dentro de
  ±50 cents; inclui o espalhamento da janela de análise.
- **Confiança**: triagem apenas — não é probabilidade de acerto.

## Limitações conhecidas

- O dataset sintético é "voz-like" (empilhamento harmônico), não voz humana.
- LibriSpeech é fala, sem referência de F0: só sustenta checagens qualitativas.
- Resultados de voz cantada real dependem das gravações do procedimento acima.
