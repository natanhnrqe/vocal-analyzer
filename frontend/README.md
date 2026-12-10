# Vocal Analyzer — Frontend

Interface web do Vocal Analyzer, construída com React 19, TypeScript e Vite.

## Requisitos

- Node.js 22.12 ou superior (testado com 24.14).
- pnpm 12.6 (fixado em `packageManager`).

## Instalação

```bash
pnpm install
```

## Execução

```bash
pnpm dev
```

O Vocal Analyzer Lab abre em <http://localhost:5173>. Mantenha o backend em
<http://localhost:8000> para carregar as opções de análise e enviar os áudios.

O microfone exige localhost ou HTTPS e suporte a Web Audio API e AudioWorklet.
A captura usa PCM mono de 16 bits na taxa de amostragem do navegador. O navegador
precisa conseguir reproduzir o áudio importado. O player, o envio e o download usam o
mesmo arquivo. Consulte na interface os limites de duração e tamanho.

## Download do áudio original

Com um áudio carregado, o painel **Áudio** mostra **Baixar áudio original (FORMATO)**.
Um arquivo importado é baixado com os mesmos bytes, nome e extensão escolhidos pelo
usuário; uma gravação é baixada como o WAV PCM já produzido pelo laboratório. O download
não chama a API, não reencoda, não converte, não normaliza e não altera o pitch.

A ação só aparece com áudio válido e não vazio, fica desabilitada durante outras
operações e some ao descartar o áudio. Trocar a gravação ou o arquivo importado limpa a
confirmação anterior. A exportação MIDI continua independente, no painel de resultados.

## Exportação MIDI

Depois de analisar um áudio, se a segmentação encontrar notas, o painel de resultados
mostra **Exportar MIDI**. A ação envia somente as notas já analisadas para
`POST /analysis/midi`, baixa o `.mid` com nome derivado do áudio original e desabilita o
botão durante a requisição. Não é preciso configurar BPM, tonalidade ou quantização; o
arquivo preserva o timing detectado na resolução MIDI.

O botão não aparece quando a análise não contém notas. Erros da API são exibidos no
próprio painel. O download usa um Blob temporário e revoga a URL ao final.

## Monitor ao vivo

Abra [Ao vivo](http://localhost:5173/#live), selecione a faixa e clique em
**Iniciar monitor**. A tela mostra a nota mais próxima, a oitava, a frequência e o
desvio em cents. O piano roll conserva os últimos dez segundos: o eixo vertical é
o teclado MIDI, com semitons, oitavas e notas rotuladas; o horizontal é o tempo.
A trajetória usa as medições reais, sem suavização, e é interrompida em silêncio,
incerteza ou falha de captura. O zoom vertical (2, 3, 4 oitavas ou a faixa inteira)
acompanha a nota cantada. **Parar monitor** libera o microfone e congela o gráfico.
Sair da página ou ocultar a aba também encerra a captura.

O piano roll também desenha as notas segmentadas como blocos no semitom mais próximo,
atrás da curva contínua. Use **Notas** para mostrar ou ocultar os blocos. A última nota
em andamento aparece com contorno tracejado (**provisória**) até que silêncio,
incerteza ou uma troca de pitch confirmem seu fim. Os blocos são derivados dos mesmos
eventos brutos; o histórico e a curva contínua não são alterados. Os parâmetros ficam
em `src/audio/live/noteSegmentation.ts` e espelham os do backend.

Durante uma incerteza curta, a última leitura confiável permanece visível por até
200 ms como **Pitch retido**, com estilo próprio para não parecer uma medição nova.
Se a incerteza continuar, a tela volta para **Pitch incerto**. Silêncio real e falhas
de captura não são mascarados pela retenção. O intervalo é configurável em
`src/audio/live/pitchPresentation.ts` (`DEFAULT_PITCH_RETENTION_SECONDS`).

O modo ao vivo é experimental e funciona localmente, inclusive com o backend
desligado. O navegador precisa ter AudioWorklet e Web Worker. A escolha da faixa
vale para a próxima sessão de captura.

## Biblioteca de referências

Abra [Biblioteca](http://localhost:5173/#library) para importar músicas de referência.
O formulário aceita WAV, MP3, FLAC, OGG e M4A/AAC, pré-preenche o título a partir do nome
do arquivo e permite informar artista, BPM, tonalidade e compasso. A lista mostra estado,
duração, origem e arquivo; o detalhe permite editar metadados e excluir com confirmação,
avisando que o áudio também será removido.

O detalhe exibe as notas esperadas em um **piano roll** colorido por origem, com playhead
sincronizado ao áudio, zoom, scroll e clique para posicionar a reprodução. Também importa
notas por MIDI (`.mid`/`.midi`) e extrai a melodia do áudio com pYIN. As notas podem ser
editadas (MIDI, início, fim e confiança), removidas e marcadas como revisadas. A extração é
síncrona, avisa que pode demorar e substitui a sequência atual.

Em **Comparar sua execução**, grave a voz pelo microfone ou importe um arquivo (até 120 s) e
clique em **Comparar execução**: o backend alinha o trecho à referência e devolve a
pontuação, os vereditos por nota e o desvio em cents. O relatório mostra o mapa no piano
roll (referência em roxo, execução colorida pelo veredito, faltantes tracejadas), as
contagens por tipo de erro e uma tabela por nota. O alinhamento é um deslocamento global
simples, e o resultado não é salvo ao recarregar a página.

A biblioteca depende do backend e usa o mesmo cliente HTTP tipado do laboratório. Detalhes
em [../docs/16-biblioteca-de-referencias.md](../docs/16-biblioteca-de-referencias.md).

## Scripts

| Script              | Função                                              |
| ------------------- | --------------------------------------------------- |
| `pnpm dev`          | Dev server com HMR.                                 |
| `pnpm build`        | Typecheck + build de produção em `dist/`.           |
| `pnpm preview`      | Servir o build em <http://localhost:4173>.          |
| `pnpm test`         | Testar áudio, download, MIDI, ao vivo e biblioteca. |
| `pnpm lint`         | Lint com oxlint.                                    |
| `pnpm lint:fix`     | Lint com correções automáticas.                     |
| `pnpm typecheck`    | Verificação de tipos com TypeScript.                |
| `pnpm format`       | Formatação com Prettier.                            |
| `pnpm format:check` | Verifica formatação sem alterar.                    |

## Configuração

| Variável            | Padrão                  | Descrição        |
| ------------------- | ----------------------- | ---------------- |
| `VITE_API_BASE_URL` | `http://localhost:8000` | URL base da API. |

Copie `.env.example` para `.env.local` se precisar alterar a URL.

## Organização

```
src/
├── components/   # StatusBadge, FeatureCard e futuros componentes visuais
├── features/     # Laboratório, ao vivo e biblioteca de referências
├── audio/        # Captura por AudioWorklet e leitura/escrita de WAV
├── services/     # Cliente HTTP, configurações, análise de pitch e referências
├── hooks/        # Ciclo de vida da gravação e verificação da API
├── types/        # Contratos da API, ambiente e biblioteca
└── utils/        # getApiBaseUrl, erros e funções puras
```

Regras:

- Componentes não implementam DSP nem chamam `fetch` diretamente.
- Toda chamada HTTP passa por `services/api/client.ts`.
- A camada `audio/` não importa React.
- O piano roll será implementado em Canvas 2D, sem biblioteca gráfica pesada.

## Qualidade

- **Lint:** oxlint, com regras de React, TypeScript e hooks.
- **Formatação:** Prettier (sem ponto e vírgula, aspas simples, largura 100).
- **Tipos:** TypeScript em modo `bundler`, com `noUnusedLocals` e `noUnusedParameters`.

Consulte [../docs/04-arquitetura.md](../docs/04-arquitetura.md) para os fluxos completos.
