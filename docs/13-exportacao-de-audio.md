# Exportação do áudio original

O laboratório permite baixar o áudio que serviu de entrada para a análise. O download
devolve o arquivo já carregado no navegador, sem edição, conversão, normalização,
filtros ou correção de pitch.

Este documento cobre o comportamento da interface e as garantias sobre os bytes. A
importação continua descrita em [11-importacao-de-audio.md](11-importacao-de-audio.md) e
a exportação MIDI em [12-exportacao-midi.md](12-exportacao-midi.md).

## Escopo

Incluído:

- download do arquivo importado exatamente como foi selecionado;
- download do WAV produzido pela gravação do microfone;
- preservação de nome, extensão, formato, bytes, taxa de amostragem e canais;
- indicação do formato original na interface;
- confirmação de sucesso ou erro no painel de áudio.

Fora do escopo:

- edição, correção de pitch, normalização ou aplicação de filtros;
- conversão do arquivo importado para outro formato;
- reamostragem, downmix ou reencodificação no download;
- persistência, banco de dados ou armazenamento remoto do áudio;
- download do áudio preparado internamente para a análise.

## Áudio importado

`importAudio` guarda em `LabAudio.blob` o próprio `File` escolhido pelo usuário. A
decodificação com `OfflineAudioContext` serve apenas para validar o conteúdo e obter
duração e canais; ela não substitui os bytes originais.

Ao baixar, o frontend usa esse Blob diretamente e dispara um link com o nome original.
Nenhuma requisição HTTP é feita e o backend não participa do download. Assim, um MP3
continua MP3, um FLAC continua FLAC e a extensão escolhida pelo usuário é mantida.

O nome de reserva `audio-original.<extensão>` só é usado se o áudio não tiver nome. Ele
não é aplicado a arquivos importados normais, para não renomear o original.

## Áudio gravado

A captura usa PCM mono de 16 bits na taxa de amostragem do `AudioContext`.
`encodeMonoWav` monta o cabeçalho WAV e os samples uma única vez; esse mesmo Blob é
usado na reprodução, no envio para análise e no download.

O arquivo baixado é o WAV já produzido pela gravação, com nome
`Gravação do microfone.wav`. A taxa de amostragem e a quantidade de canais do WAV são
preservadas porque o Blob não é reprocessado. O download não aplica normalização,
filtros ou alteração de pitch.

## Fluxo

1. O usuário grava ou importa um áudio válido.
2. O painel **Áudio** exibe a prévia e a ação **Baixar áudio original (FORMATO)**.
3. Ao clicar, o frontend cria uma URL temporária para o Blob existente.
4. O navegador baixa o arquivo com o nome e os bytes atuais.
5. A URL temporária é revogada e o painel mostra a confirmação.

Substituir o áudio por uma nova gravação ou importação descarta a confirmação anterior.
Descartar o áudio remove a ação, pois não há mais arquivo para baixar.

## Interface

- A ação aparece somente quando `LabAudio` existe e o Blob não está vazio.
- O botão fica desabilitado enquanto outra operação do laboratório está em andamento.
- O formato original é mostrado no rótulo e em uma dica abaixo do botão.
- Erros ao disparar o download são exibidos no próprio painel de áudio.
- A exportação MIDI continua independente, no painel de resultados, e não é alterada
  pelo download do áudio.

## Limitações

- O áudio só pode ser baixado enquanto estiver carregado na sessão; não há persistência.
- O navegador pode sanitizar nomes de arquivo inválidos no sistema operacional, mas o
  nome sugerido pelo aplicativo é o original.
- A gravação é mono porque o pipeline de captura atual recolhe um único canal. Áudios
  importados mono ou estéreo são preservados como estão.
- O download não recupera um áudio depois que ele foi descartado ou substituído.

## Testes

`frontend/tests/audioExport.test.mjs` cobre:

- habilitação apenas com áudio válido e não vazio;
- bytes, nome e extensão originais de um arquivo importado;
- WAV gravado com taxa e canais preservados;
- áudio estéreo importado sem downmix;
- troca de arquivo e nova gravação usando sempre o áudio atual;
- nome de reserva quando o áudio não tem nome;
- ausência de chamada à API e compatibilidade com a exportação MIDI.
