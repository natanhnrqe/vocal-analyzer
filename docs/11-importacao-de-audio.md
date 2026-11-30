# Importação de áudio

O laboratório aceita gravações do microfone e arquivos WAV, MP3, FLAC, OGG e
M4A/AAC. A importação preserva o arquivo original, valida o conteúdo no backend e
entrega ao pYIN um sinal na taxa do pipeline. Este documento descreve o fluxo, as
dependências e os limites; a segmentação e o piano roll continuam descritos em
[08-processamento-de-audio.md](08-processamento-de-audio.md).

## Formatos aceitos

| Formato | Identificação pelo conteúdo | Decodificador principal | Observações |
| --- | --- | --- | --- |
| WAV | `RIFF`/`RF64` + `WAVE` | SoundFile/libsndfile | PCM inteiro ou float, mono ou estéreo. |
| FLAC | `fLaC` | SoundFile/libsndfile | Sem perdas; mono ou estéreo. |
| OGG | `OggS` | SoundFile/libsndfile | Vorbis é o caso comum; o FFmpeg serve de fallback. |
| MP3 | `ID3` ou sincronismo MPEG | SoundFile/libsndfile | O FFmpeg serve de fallback se o libsndfile não decodificar. |
| M4A/MP4 | caixa `ftyp` | FFmpeg | Inclui AAC em contêiner MP4; usa a primeira faixa de áudio. |
| AAC ADTS | sincronismo ADTS | FFmpeg | Fluxo AAC sem contêiner MP4. |

A extensão do arquivo e o `Content-Type` enviado pelo navegador são apenas
informativos. O backend lê os primeiros bytes e decide o formato real; um arquivo
renomeado para `.mp3` não é tratado como MP3 se o conteúdo não corresponder.

## Fluxo

1. O navegador valida tamanho, identifica o formato pelo conteúdo e decodifica o
   arquivo com `OfflineAudioContext` para obter duração e número de canais.
2. O arquivo original é enviado ao endpoint `POST /analysis/pitch`, sem conversão
   no cliente. O `Content-Type` usa o tipo do arquivo ou
   `application/octet-stream`.
3. A rota limita o upload a **16 MiB**, rejeita corpo vazio e encaminha os bytes
   ao serviço `analyze_audio`.
4. O serviço `load_audio` detecta o formato, decodifica em memória, valida canais,
   taxa e duração e reamostra para **22.050 Hz** com `soxr_hq`.
5. O motor de pitch reduz o sinal para mono pela média dos canais, estima a F0 com
   pYIN e segmenta as notas. O metadado `channels` continua informando a
   quantidade original de canais.

Nenhum arquivo do usuário é sobrescrito. A decodificação e a reamostragem usam
memória; o FFmpeg recebe os bytes por `stdin` e devolve WAV float32 por `stdout`.
Arquivos temporários não são necessários.

## Dependências

- **SoundFile 0.13.1 / libsndfile 1.2.2**: leitura de WAV, FLAC, OGG e MP3.
- **Librosa 0.11**: reamostragem `soxr_hq`.
- **imageio-ffmpeg 0.8.2**: fornece o binário do FFmpeg usado em M4A/MP4, AAC
  ADTS e como fallback de MP3/OGG. O binário é instalado junto com o pacote
  Python e não depende de um FFmpeg global no `PATH`.
- **NumPy**: amostras em `float64`, contíguas e validadas contra `NaN`/infinito.

## Limites e validações

| Regra | Valor/comportamento |
| --- | --- |
| Tamanho do upload | 16 MiB (`MAX_AUDIO_BYTES`). |
| Duração | 30 s (`MAX_DURATION_SECONDS`). |
| Canais | Mono ou estéreo; mais de dois canais é rejeitado. |
| Taxa de amostragem de origem | 8.000 a 192.000 Hz. |
| Taxa de análise | 22.050 Hz. |
| Representação | `float64`; WAV/FLAC inteiros são normalizados pelo libsndfile. |
| Conteúdo vazio/corrompido | Rejeitado antes da análise. |

Os limites atuais não foram aumentados. O backend valida o tamanho enquanto lê o
corpo da requisição e valida a duração antes de carregar o sinal inteiro quando o
decodificador informa o número de quadros.

## Erros

O contrato HTTP continua sendo
`{"error": {"code": "...", "message": "..."}}`. As mensagens não incluem stack
traces nem detalhes internos.

| Código | Situação |
| --- | --- |
| `empty_audio` | Corpo vazio. |
| `audio_too_large` | Upload acima de 16 MiB. |
| `audio_too_long` | Duração acima de 30 s. |
| `invalid_wav` | Formato não suportado, conteúdo corrompido, canais/taxa inválidos ou falha de decodificação. O código é mantido por compatibilidade com clientes anteriores. |
| `invalid_pitch_parameters` | `fmin_hz`/`fmax_hz` fora das opções aceitas. |

## Limitações

- O navegador precisa conseguir decodificar o arquivo para exibir a duração e a
  prévia. Se o navegador não suportar o codec, a importação é recusada antes do
  envio, mesmo que o backend consiga decodificá-lo.
- M4A/AAC depende do FFmpeg empacotado. Áudio protegido por DRM não é suportado.
- MP3 e AAC podem introduzir pequeno atraso de codificador; a duração exibida e a
  análise podem variar alguns milissegundos em relação ao áudio original.
- OGG é identificado pelo contêiner; codecs exóticos podem falhar no libsndfile e
  no FFmpeg. Nesse caso, o arquivo é rejeitado com mensagem genérica.
- A importação não faz separação de fontes, correção de pitch nem comparação vocal.
  O arquivo original pode ser baixado sem conversão; o fluxo está em
  [13-exportacao-de-audio.md](13-exportacao-de-audio.md). A exportação MIDI continua
  descrita em [12-exportacao-midi.md](12-exportacao-midi.md).

## Testes

`backend/tests/test_audio_import.py` cobre detecção por magic bytes, leitura dos
cinco formatos, reamostragem, mono/estéreo, duração, canais, taxa incomum,
conteúdo inválido, limite de duração, preservação do arquivo original e o fluxo
HTTP com M4A, AAC e MP3.

`frontend/tests/wav.test.mjs` cobre a detecção no cliente, a importação com
metadados, erros de tamanho/formato/decodificação, canais e duração.
