# Desktop (futuro)

Este diretório está reservado para o empacotamento desktop do Vocal Analyzer. **Nada foi
implementado ainda.**

## Decisão

O produto seguirá o conceito **Web First, Desktop Ready** (ADR-004): a interface React é
desenvolvida para rodar no navegador e ser reutilizada dentro de uma janela desktop.

A tecnologia escolhida para o empacotamento é o **Tauri** (Rust + WebView do sistema).

## Por que Tauri

- Binário menor e menor consumo de memória do que Electron.
- Uso do WebView nativo do sistema operacional.
- Acesso controlado a arquivos, microfone e sistema por comandos explícitos.
- Integração com o frontend web existente.

## O que será necessário

1. Instalar Rust e as dependências de build do Tauri em cada sistema operacional.
2. Criar `desktop/src-tauri/` com a configuração do aplicativo.
3. Definir como o frontend será servido (build estático embutido).
4. Decidir se o backend Python será:
   - executado como processo local empacotado;
   - acessado por uma API remota;
   - reimplementado parcialmente em Rust (não recomendado para DSP complexo).
5. Adaptar o acesso a arquivos e microfone atrás de abstrações, evitando APIs exclusivas
   do navegador na camada de domínio.
6. Configurar assinatura, atualização e distribuição.

## Pré-requisitos para quando chegar a hora

- Rust (stable) e Cargo.
- Ferramentas de build nativas por plataforma (MSVC no Windows, Xcode no macOS,
  WebKitGTK no Linux).
- Frontend com build de produção estável.

## Fora de escopo agora

- Configuração do Tauri.
- Empacotamento do backend Python.
- Instaladores, assinatura e auto-update.

Enquanto o fluxo web não estiver validado (Marco 1), não há motivo para pagar o custo de
manutenção de uma segunda plataforma.
