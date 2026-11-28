# 03 — Requisitos não funcionais

Os requisitos não funcionais são identificados como `RNF-NN` e organizados por categoria.
Quando uma meta numérica ainda não foi validada por medição, ela é registrada
explicitamente como **pendente de validação** — não como promessa de produto.

**Status:** todos os RNF estão `Planejado` ou `Parcial` nesta fase. Nenhuma meta de
desempenho ou precisão foi medida ainda.

## Desempenho e latência

| ID | Requisito | Critério de verificação | Status |
| --- | --- | --- | --- |
| RNF-01 | A interface deve permanecer responsiva durante captura e reprodução de áudio. | Medir frame rate do piano roll e resposta a interações durante gravação; meta inicial de 60 fps em desktop, **pendente de validação**. | Planejado |
| RNF-02 | A análise de um arquivo importado deve ter latência compatível com uso interativo. | Medir tempo total para arquivos de 30 s, 1 min e 3 min; definir meta após o primeiro protótipo do Marco 1. | Planejado |
| RNF-03 | O acompanhamento em tempo real deve ter atraso perceptual aceitável. | Medir atraso entre som produzido e nota exibida; meta **pendente de validação** (referência inicial: abaixo de 100 ms, a confirmar com testes). | Planejado |
| RNF-04 | O upload de áudio não deve bloquear a thread principal do navegador. | Verificar uso de `fetch`/streams e ausência de operações síncronas pesadas na UI. | Planejado |
| RNF-05 | O backend não deve bloquear o event loop durante processamento pesado. | Revisar endpoints que usam CPU; usar `run_in_threadpool` ou fila de tarefas. | Planejado |

## Precisão e confiabilidade

| ID | Requisito | Critério de verificação | Status |
| --- | --- | --- | --- |
| RNF-06 | A detecção de pitch deve ser avaliada com um conjunto de referência rotulado. | Relatar acurácia bruta, acurácia de contorno e erro em cents em dataset documentado (ex.: MIR-1K ou gravações próprias anotadas). | Planejado |
| RNF-07 | Erros de oitava devem ser medidos separadamente de erros de afinação. | Calcular taxa de erro de oitava (octave error rate) e comparar algoritmos. Meta numérica **pendente de validação**. | Planejado |
| RNF-08 | O sistema deve evitar notas espúrias em silêncio, ruído e consoantes. | Testar com trechos sem voz e registrar falsos positivos por segundo. | Planejado |
| RNF-09 | Resultados devem ser determinísticos para a mesma entrada e parâmetros. | Repetir a análise duas vezes e comparar eventos; documentar fontes de não determinismo. | Planejado |
| RNF-10 | Parâmetros de análise (faixa de F0, limiar de confiança, duração mínima) devem ser configuráveis e documentados. | Verificar configuração exposta e registrada nos metadados da análise. | Planejado |

## Compatibilidade

| ID | Requisito | Critério de verificação | Status |
| --- | --- | --- | --- |
| RNF-11 | O frontend deve funcionar nas versões atuais de Chrome, Edge, Firefox e Safari. | Teste manual da página inicial e, futuramente, de captura com `AudioWorklet` e `getUserMedia`. | Parcial |
| RNF-12 | Recursos indisponíveis devem degradar com mensagem clara, sem quebrar a aplicação. | Simular ausência de `AudioContext`, microfone negado e formato não suportado. | Planejado |
| RNF-13 | O código deve permanecer compatível com empacotamento desktop via Tauri. | Evitar APIs exclusivas do navegador na camada de domínio; isolar acesso a arquivos e microfone. | Planejado |
| RNF-14 | O ambiente de desenvolvimento deve funcionar em Windows, Linux e macOS. | Documentar comandos e evitar dependências de shell específicas. | Parcial |

## Segurança

| ID | Requisito | Critério de verificação | Status |
| --- | --- | --- | --- |
| RNF-15 | O CORS deve permitir apenas origens conhecidas. | Teste automatizado rejeitando origem desconhecida (já implementado para `/health`). | Implementado |
| RNF-16 | Uploads devem validar extensão, tipo MIME declarado e conteúdo real do arquivo. | Testes com arquivo renomeado, arquivo vazio e conteúdo malicioso. | Planejado |
| RNF-17 | Uploads devem ter limite de tamanho configurável. | Requisição acima do limite deve retornar erro 413 no contrato padrão. | Planejado |
| RNF-18 | Nomes de arquivo enviados pelo usuário não devem ser usados diretamente em caminhos do sistema. | Revisão de código e teste com `../`, caracteres reservados e nomes duplicados. | Planejado |
| RNF-19 | Erros internos não devem expor stack traces ou caminhos do servidor ao cliente. | Handler global já retorna mensagem genérica e registra o erro em log. | Implementado |
| RNF-20 | Dependências devem ser verificadas periodicamente contra vulnerabilidades conhecidas. | Executar auditoria de dependências no CI (a configurar). | Planejado |

## Privacidade

| ID | Requisito | Critério de verificação | Status |
| --- | --- | --- | --- |
| RNF-21 | A captura de microfone deve ocorrer somente após ação explícita e consentimento do usuário. | Verificar que nenhum fluxo de áudio é aberto no carregamento da página. | Planejado |
| RNF-22 | Áudio ao vivo não deve ser enviado continuamente ao servidor quando o processamento puder ocorrer localmente. | Revisar chamadas de rede durante gravação; documentar o que é enviado. | Planejado |
| RNF-23 | Arquivos enviados devem ter prazo de retenção definido e comunicado. | Definir política antes de habilitar upload em produção. | Planejado |
| RNF-24 | Nenhum áudio de usuário deve ser usado para treinar modelos sem consentimento explícito. | Registrar política e controles no produto. | Planejado |

## Manutenibilidade e qualidade

| ID | Requisito | Critério de verificação | Status |
| --- | --- | --- | --- |
| RNF-25 | O frontend deve compilar sem erros de TypeScript. | `pnpm typecheck` e `pnpm build` no CI. | Implementado |
| RNF-26 | O frontend deve passar no lint e na formatação. | `pnpm lint` e `pnpm format:check`. | Implementado |
| RNF-27 | O backend deve passar em lint, formatação e testes. | `uv run ruff check .`, `uv run ruff format --check .`, `uv run pytest`. | Implementado |
| RNF-28 | A API deve manter um contrato de erro único e documentado. | Teste automatizado do envelope `{"error": {"code", "message"}}`. | Implementado |
| RNF-29 | O motor de áudio deve ser testável sem subir a API. | Testes unitários de `app/audio_engine` sem `TestClient`. | Implementado |
| RNF-30 | Toda decisão arquitetural relevante deve ser registrada em ADR. | Revisão de PRs e pasta `docs/09-decisoes-arquiteturais.md`. | Parcial |

## Escalabilidade e operação

| ID | Requisito | Critério de verificação | Status |
| --- | --- | --- | --- |
| RNF-31 | A API deve ser stateless, permitindo múltiplas instâncias no futuro. | Nenhum estado de sessão em memória do processo; uploads tratados como recursos. | Planejado |
| RNF-32 | Análises longas devem poder migrar para processamento assíncrono sem alterar o contrato do frontend. | Projetar endpoints com `analysis_id` e status consultável. | Planejado |
| RNF-33 | O serviço deve expor verificação de saúde para orquestradores. | `GET /health` já implementado e testado. | Implementado |
| RNF-34 | Logs devem permitir diagnosticar falhas sem registrar conteúdo de áudio. | Revisar logs; nunca logar bytes ou caminhos sensíveis. | Parcial |

## Usabilidade e acessibilidade

| ID | Requisito | Critério de verificação | Status |
| --- | --- | --- | --- |
| RNF-35 | Mensagens de erro devem explicar o problema e a ação esperada. | Revisão de textos e testes manuais dos fluxos de falha. | Parcial |
| RNF-36 | A interface deve ser navegável por teclado e ter contraste adequado. | Auditoria com meta WCAG 2.1 AA, **pendente de validação formal**. | Planejado |
| RNF-37 | O piano roll deve continuar legível em telas pequenas e com zoom. | Testes visuais em larguras de 360 px a 1920 px. | Planejado |
| RNF-38 | O produto deve operar em português brasileiro, com textos centralizados para futura internacionalização. | Verificar ausência de strings de UI espalhadas em componentes de domínio. | Planejado |

## Metas pendentes de validação

As metas abaixo **não devem ser tratadas como compromissos** até existir um protótipo
medido:

1. Latência máxima do acompanhamento em tempo real (RNF-03).
2. Tempo máximo de análise para 1 minuto de áudio (RNF-02).
3. Taxa máxima de erro de oitava (RNF-07).
4. Erro médio em cents aceitável para o treinador (RNF-06).
5. Consumo máximo de memória/CPU no navegador durante gravação (RNF-01).

O Marco 1 deve produzir um relatório de medição antes de fixar qualquer um desses
números.
