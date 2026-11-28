# Camada de áudio (frontend)

Este diretório concentrará a captura, reprodução e o processamento de áudio
executado no navegador. Ele será preenchido no **Marco 1**, mantendo as
seguintes fronteiras:

- `audioContext.ts` — criação e ciclo de vida do `AudioContext`.
- `microphone.ts` — permissão, seleção de dispositivo e stream de entrada.
- `recorder.ts` — gravação via `AudioWorklet`/`MediaRecorder` e geração de `Blob`.
- `player.ts` — reprodução de áudios importados e gravados.
- `worklets/` — processadores executados na thread de áudio (ex.: medidor de
  nível e envio de buffers para análise em tempo real).
- `wav.ts` — codificação/decodificação WAV quando necessário.

Regras:

1. Nenhum componente React deve conhecer detalhes de `AudioContext`,
   `AudioWorklet` ou formatos de arquivo.
2. A camada de áudio não deve importar React.
3. A comunicação com a API (upload de arquivos, download de MIDI) pertence a
   `src/services/api/`, não a este diretório.
4. O código deve evitar APIs exclusivas do navegador sempre que existir
   alternativa compatível com o empacotamento desktop via Tauri.
