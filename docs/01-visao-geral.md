# 01 — Visão geral

## 1. Resumo executivo

O **Vocal Analyzer** é uma aplicação de análise vocal e aprendizado musical. A partir de
uma gravação de voz — capturada pelo microfone ou importada de um arquivo WAV/MP3 — o
sistema identifica as notas cantadas e as apresenta em um piano roll, no estilo de
ferramentas profissionais de edição vocal como o Melodyne.

O produto será construído em três marcos incrementais: **analisador vocal**, **treinador
vocal** e **editor/corretor vocal**. Esta documentação descreve a fundação técnica do
projeto, não o produto final.

> **Estado atual:** fase 0 (estruturação). Apenas a base técnica, a documentação e os
> endpoints de verificação existem. Nenhuma análise de áudio foi implementada.

## 2. Problema

Cantar afinado exige perceber algo que o ouvido humano não mostra com precisão: a altura
exata de cada nota, sua duração e sua relação com a referência. Ferramentas existentes
resolvem parte do problema, mas costumam ser:

- caras e fechadas (softwares profissionais de edição vocal);
- pouco didáticas (mostram o resultado, não o processo de aprendizado);
- especializadas em correção, e não em diagnóstico e prática;
- dependentes de computadores potentes e fluxos de trabalho complexos.

Além disso, iniciantes não conseguem distinguir "cantei errado" de "cantei na oitava
errada", "entrei atrasado" ou "segurei a nota por tempo insuficiente". Sem feedback
visual e objetivo, a prática vocal se torna tentativa e erro.

## 3. Proposta de valor

1. **Ver a própria voz.** Transformar áudio em notas visíveis, com nome, oitava,
   frequência, desvio em cents e duração.
2. **Precisão antes de efeitos.** Priorizar detecção confiável de pitch e de oitava,
   especialmente contra erros causados por harmônicos.
3. **Prática guiada.** Comparar a execução do usuário com uma referência vocal e apontar
   exatamente onde e como houve desvio (afinação, oitava, duração, timing).
4. **Edição vocal acessível.** Evoluir para correção de pitch com controle de intensidade,
   vibrato e transições, sem prometer Auto-Tune em tempo real.
5. **Privacidade por padrão.** Manter captura e processamento inicial no dispositivo
   sempre que possível; enviar áudio ao servidor apenas quando necessário.

## 4. Público-alvo

| Público | Necessidade principal |
| --- | --- |
| Cantores iniciantes | Entender o que estão cantando e onde erram. |
| Estudantes de canto | Praticar com feedback objetivo e acompanhar a evolução. |
| Professores de canto | Demonstrar visualmente afinação, oitava e timing aos alunos. |
| Músicos e produtores | Extrair MIDI de performances vocais e corrigir gravações. |
| Desenvolvedores/pesquisadores | Reutilizar o motor de análise e os dados estruturados. |

## 5. Objetivos

### Objetivo geral

Construir uma plataforma web (preparada para desktop) capaz de analisar, visualizar,
praticar e corrigir performances vocais com confiabilidade técnica.

### Objetivos específicos

- Capturar e reproduzir áudio no navegador com baixa latência.
- Detectar F0 e converter frequências em notas musicais com oitava correta.
- Segmentar notas (início, fim, duração) e representá-las em um piano roll.
- Exportar a gravação original e a transcrição em MIDI.
- Comparar performances do usuário com referências vocais.
- Corrigir pitch preservando características expressivas (vibrato, transições).
- Manter a arquitetura preparada para empacotamento desktop via Tauri.

## 6. Escopo

### 6.1 Escopo do produto

- Análise de voz monofônica (uma voz por vez).
- Formatos iniciais: WAV e MP3.
- Interface web responsiva, com visualização em Canvas 2D.
- Processamento local para captura e pré-análise; backend para análises pesadas.
- Catálogo de músicas com referências vocais previamente analisadas (Marco 2).

### 6.2 Fora de escopo (por enquanto)

- Polifonia, instrumentos e separação de fontes em tempo real.
- Auto-Tune em tempo real com latência de palco.
- Reconhecimento de letra, transcrição fonética ou avaliação de dicção.
- Colaboração multiusuário, streaming e marketplace.
- Aplicativo mobile nativo.
- Banco de dados e autenticação na fase atual.

## 7. Os três marcos

### Marco 1 — Analisador vocal

**Objetivo:** transformar uma gravação de voz em uma representação visual de notas
musicais.

- Captura de microfone e gravação.
- Importação de WAV/MP3 e reprodução.
- Detecção de F0, conversão para notas e identificação de oitava.
- Segmentação de início/fim de notas.
- Piano roll em Canvas 2D.
- Informações de nota, oitava, frequência e duração.
- Exportação do áudio original e da transcrição em MIDI.
- Base para acompanhamento em tempo real durante a gravação.

### Marco 2 — Treinador vocal

**Objetivo:** permitir praticar músicas e comparar a execução do usuário com uma
referência vocal.

- Catálogo de músicas e seleção de tonalidade.
- Reprodução da referência e, futuramente, faixas vocais isoladas (Demucs).
- Captura da voz do usuário durante a reprodução.
- Comparação de afinação, oitava, duração e timing.
- Pontuação e relatório visual dos erros.
- Primeira versão com linhas vocais pré-analisadas, sem separação automática.

### Marco 3 — Editor e corretor vocal

**Objetivo:** editar e corrigir a afinação de gravações.

- Correção automática de pitch e ajuste manual de notas.
- Alteração de tonalidade.
- Controle de intensidade da correção.
- Ajuste de duração, preservação de vibrato e controle de transições.
- Exportação do áudio corrigido.

> Correção vocal detalhada (offline, com controle por nota) é tecnicamente distinta de
> Auto-Tune em tempo real. O produto prioriza a primeira.

## 8. Princípios norteadores

1. **Confiabilidade mensurável.** Toda decisão sobre pitch deve ser validada com dados e
   métricas, não apenas com impressão auditiva.
2. **Separação de responsabilidades.** Interface, captura de áudio, API e DSP evoluem em
   camadas independentes.
3. **Local-first quando possível.** Áudio ao vivo não deve trafegar continuamente.
4. **Evolução incremental.** Nenhum marco depende de infraestrutura prematura (banco,
   IA, desktop) para entregar valor.
5. **Documentação como parte do produto.** Decisões, contratos e limitações ficam
   registrados junto ao código.

## 9. Glossário rápido

| Termo | Definição |
| --- | --- |
| F0 | Frequência fundamental da vibração das pregas vocais. |
| Pitch | Percepção de altura musical; aproximada por F0. |
| Harmônico | Componente em múltiplo inteiro da F0. |
| Cents | Centésimo de semitom; 1200 cents = 1 oitava. |
| Piano roll | Grade tempo × altura usada para representar notas. |
| MIDI | Protocolo de eventos musicais (nota, tempo, intensidade), não áudio. |
| YIN / pYIN | Algoritmos de estimação de F0 (determinístico / probabilístico). |
| CREPE | Rede neural para estimação de pitch. |
| Demucs | Modelo de separação de fontes sonoras. |

## 10. Documentos relacionados

- [Requisitos funcionais](02-requisitos-funcionais.md)
- [Requisitos não funcionais](03-requisitos-nao-funcionais.md)
- [Arquitetura](04-arquitetura.md)
- [Stack tecnológica](05-stack-tecnologica.md)
- [Roadmap](06-roadmap.md)
- [Modelo de dados](07-modelo-de-dados.md)
- [Processamento de áudio](08-processamento-de-audio.md)
- [Decisões arquiteturais](09-decisoes-arquiteturais.md)
