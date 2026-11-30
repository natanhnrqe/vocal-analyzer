import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encodeMonoWav, importAudio } from '../src/audio/wav.ts'
import {
  audioExportFilename,
  audioExportLabel,
  audioExportStatus,
  canExportAudio,
  saveAudioBlob,
} from '../src/features/lab/audioExportSupport.ts'
import { canExportMidi } from '../src/features/lab/midiExportSupport.ts'

const limits = { maxBytes: 1024 * 1024, maxSeconds: 30 }
const note = {
  startSeconds: 0,
  endSeconds: 0.5,
  durationSeconds: 0.5,
  frequencyHz: 261.63,
  midi: 60,
  name: 'C',
  octave: 4,
  cents: 0,
  confidence: 0.8,
  pitchCurveHz: [261.6, 261.7],
}

async function withDecoder(decoded, run) {
  const original = globalThis.OfflineAudioContext
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() {
      return decoded
    }
  }
  try {
    return await run()
  } finally {
    globalThis.OfflineAudioContext = original
  }
}

function captureDownload(run) {
  const originalCreate = URL.createObjectURL
  const originalRevoke = URL.revokeObjectURL
  const hadDocument = 'document' in globalThis
  const originalDocument = globalThis.document
  const clicked = []
  const revoked = []
  let captured = null
  const link = {
    href: '',
    download: '',
    rel: '',
    click() {
      clicked.push({ href: this.href, download: this.download })
    },
    remove() {},
  }

  URL.createObjectURL = (blob) => {
    captured = blob
    return 'blob:audio'
  }
  URL.revokeObjectURL = (url) => revoked.push(url)
  globalThis.document = {
    body: { append() {} },
    createElement: () => link,
  }

  try {
    run()
    return { captured, clicked, revoked }
  } finally {
    if (originalCreate) URL.createObjectURL = originalCreate
    else delete URL.createObjectURL
    if (originalRevoke) URL.revokeObjectURL = originalRevoke
    else delete URL.revokeObjectURL
    if (hadDocument) globalThis.document = originalDocument
    else delete globalThis.document
  }
}

function stereoWav() {
  const dataBytes = 8
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  view.setUint32(0, 0x52494646)
  view.setUint32(4, buffer.byteLength - 8, true)
  view.setUint32(8, 0x57415645)
  view.setUint32(12, 0x666d7420)
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 2, true)
  view.setUint32(24, 48000, true)
  view.setUint32(28, 48000 * 4, true)
  view.setUint16(32, 4, true)
  view.setUint16(34, 16, true)
  view.setUint32(36, 0x64617461)
  view.setUint32(40, dataBytes, true)
  ;[100, -100, 200, -200].forEach((sample, index) => {
    view.setInt16(44 + index * 2, sample, true)
  })
  return new Uint8Array(buffer)
}

test('habilita o download apenas com áudio válido e não vazio', () => {
  const audio = encodeMonoWav([Float32Array.of(0.5)], 48000)

  assert.equal(canExportAudio(audio), true)
  assert.equal(canExportAudio(null), false)
  assert.equal(canExportAudio(undefined), false)
  assert.equal(canExportAudio({ ...audio, blob: new Blob([]) }), false)
  assert.equal(audioExportLabel(null), 'Baixar áudio original')
})

test('importado baixa os bytes, o nome e a extensão originais', async () => {
  const originalBytes = new Uint8Array([
    0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfb, 0x90, 0x64,
  ])
  const file = new File([originalBytes], 'Minha Voz (final).mp3', { type: 'audio/mpeg' })
  const audio = await withDecoder({ numberOfChannels: 2, duration: 1.25, sampleRate: 48000 }, () =>
    importAudio(file, limits),
  )

  assert.equal(audioExportFilename(audio), 'Minha Voz (final).mp3')
  assert.equal(audioExportLabel(audio), 'Baixar áudio original (MP3)')

  const download = captureDownload(() => saveAudioBlob(audio.blob, audioExportFilename(audio)))

  assert.equal(download.captured, audio.blob)
  assert.deepEqual(new Uint8Array(await download.captured.arrayBuffer()), originalBytes)
  assert.deepEqual(download.clicked, [{ href: 'blob:audio', download: 'Minha Voz (final).mp3' }])
  assert.deepEqual(download.revoked, ['blob:audio'])
})

test('gravação baixa o WAV produzido com taxa e canais preservados', async () => {
  const audio = encodeMonoWav([Float32Array.of(0.25, -0.25), Float32Array.of(0.5)], 44100)
  const buffer = await audio.blob.arrayBuffer()
  const view = new DataView(buffer)

  assert.equal(audioExportFilename(audio), 'Gravação do microfone.wav')
  assert.equal(audioExportLabel(audio), 'Baixar áudio original (WAV)')
  assert.equal(view.getUint16(22, true), 1)
  assert.equal(view.getUint32(24, true), 44100)
  assert.equal(view.getUint16(34, true), 16)

  const download = captureDownload(() => saveAudioBlob(audio.blob, audioExportFilename(audio)))
  assert.equal(download.captured, audio.blob)
  assert.deepEqual(new Uint8Array(await download.captured.arrayBuffer()), new Uint8Array(buffer))
})

test('áudio estéreo importado continua estéreo no download', async () => {
  const originalBytes = stereoWav()
  const file = new File([originalBytes], 'duas-vozes.wav', { type: 'audio/wav' })
  const audio = await withDecoder({ numberOfChannels: 2, duration: 0.001, sampleRate: 48000 }, () =>
    importAudio(file, limits),
  )

  const download = captureDownload(() => saveAudioBlob(audio.blob, audioExportFilename(audio)))
  const bytes = new Uint8Array(await download.captured.arrayBuffer())
  const view = new DataView(bytes.buffer)

  assert.deepEqual(bytes, originalBytes)
  assert.equal(view.getUint16(22, true), 2)
  assert.equal(view.getUint32(24, true), 48000)
  assert.deepEqual(download.clicked, [{ href: 'blob:audio', download: 'duas-vozes.wav' }])
})

test('trocar o arquivo ou gravar de novo usa o áudio atual', async () => {
  const firstFile = new File([new Uint8Array([0x49, 0x44, 0x33, 1])], 'primeira.mp3')
  const secondFile = new File([new Uint8Array([0x49, 0x44, 0x33, 2])], 'segunda.mp3')
  const first = await withDecoder({ numberOfChannels: 1, duration: 1, sampleRate: 48000 }, () =>
    importAudio(firstFile, limits),
  )
  const second = await withDecoder({ numberOfChannels: 1, duration: 2, sampleRate: 48000 }, () =>
    importAudio(secondFile, limits),
  )

  assert.equal(audioExportFilename(first), 'primeira.mp3')
  assert.equal(audioExportFilename(second), 'segunda.mp3')

  const firstDownload = captureDownload(() => saveAudioBlob(first.blob, audioExportFilename(first)))
  const secondDownload = captureDownload(() =>
    saveAudioBlob(second.blob, audioExportFilename(second)),
  )
  assert.deepEqual(firstDownload.clicked, [{ href: 'blob:audio', download: 'primeira.mp3' }])
  assert.deepEqual(secondDownload.clicked, [{ href: 'blob:audio', download: 'segunda.mp3' }])

  const recording = encodeMonoWav([Float32Array.of(0.1, 0.2)], 48000)
  const recordingDownload = captureDownload(() =>
    saveAudioBlob(recording.blob, audioExportFilename(recording)),
  )
  assert.deepEqual(recordingDownload.clicked, [
    { href: 'blob:audio', download: 'Gravação do microfone.wav' },
  ])
})

test('limpa a confirmação quando o áudio é substituído', () => {
  const first = encodeMonoWav([Float32Array.of(0.1)], 48000)
  const second = encodeMonoWav([Float32Array.of(0.2)], 48000)
  const status = { tone: 'positive', text: 'Áudio baixado: primeiro.wav' }
  const feedback = { audio: first, status }

  assert.equal(audioExportStatus(feedback, first), status)
  assert.equal(audioExportStatus(feedback, second), null)
  assert.equal(audioExportStatus(null, first), null)
})

test('usa um nome de reserva apenas quando o áudio não tem nome', () => {
  const audio = {
    blob: new Blob([new Uint8Array([1])]),
    name: '',
    format: 'FLAC',
    durationSeconds: 1,
  }

  assert.equal(audioExportFilename(audio), 'audio-original.flac')
})

test('o download não depende da API e não interfere na exportação MIDI', async () => {
  const audio = encodeMonoWav([Float32Array.of(0.5)], 48000)
  const originalFetch = globalThis.fetch
  const notes = [note]

  globalThis.fetch = () => {
    throw new Error('o download do áudio não deve chamar a API')
  }
  try {
    assert.equal(canExportMidi(notes), true)
    const download = captureDownload(() => saveAudioBlob(audio.blob, audioExportFilename(audio)))
    assert.equal(download.captured, audio.blob)
    assert.equal(canExportMidi(notes), true)
  } finally {
    globalThis.fetch = originalFetch
  }
})
