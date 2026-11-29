export async function openUnprocessedMicrophone(): Promise<MediaStream> {
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      throw new Error(
        'Permita o acesso ao microfone nas configurações do navegador e tente novamente.',
      )
    }
    if (error instanceof DOMException && error.name === 'NotFoundError') {
      throw new Error('Nenhum microfone foi encontrado.')
    }
    throw error
  }
  const settings = stream.getAudioTracks()[0]?.getSettings()
  if (
    !settings ||
    settings.echoCancellation ||
    settings.noiseSuppression ||
    settings.autoGainControl
  ) {
    stream.getTracks().forEach((track) => track.stop())
    throw new Error(
      settings
        ? 'O navegador manteve efeitos ativos no microfone. Tente outro dispositivo.'
        : 'Nenhum microfone foi encontrado.',
    )
  }
  return stream
}
