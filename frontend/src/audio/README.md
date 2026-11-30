# Camada de áudio (frontend)

- `microphone.ts` solicita permissão, desliga os efeitos do navegador e mantém o
  ciclo de vida da captura.
- `pcmCapture.worklet.js` recolhe amostras mono em lotes na thread de áudio.
- `wav.ts` identifica WAV, MP3, FLAC, OGG e M4A/AAC pelo conteúdo, valida a
  importação e codifica as amostras gravadas em WAV PCM de 16 bits.

O hook `useMicrophone` adapta a captura para a interface React. A reprodução usa
o leitor de áudio do navegador e o envio passa por `src/services/api/`. O download do
áudio original reutiliza o Blob de `LabAudio` sem recriar o arquivo.
