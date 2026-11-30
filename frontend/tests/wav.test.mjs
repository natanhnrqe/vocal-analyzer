import assert from 'node:assert/strict'
import { test } from 'node:test'
import { detectAudioFormat, encodeMonoWav, importAudio } from '../src/audio/wav.ts'

const limits = { maxBytes: 1024, maxSeconds: 30 }

function bufferOf(...bytes) {
  return new Uint8Array(bytes).buffer
}

test('codifica amostras em WAV PCM mono de 16 bits na taxa da captura', async () => {
  const audio = encodeMonoWav([Float32Array.of(-1, -0.5), Float32Array.of(0, 0.5, 1)], 48000)
  const buffer = await audio.blob.arrayBuffer()
  const view = new DataView(buffer)

  assert.equal(audio.blob.type, 'audio/wav')
  assert.equal(audio.format, 'WAV')
  assert.equal(audio.durationSeconds, 5 / 48000)
  assert.equal(view.getUint32(0), 0x52494646)
  assert.equal(view.getUint32(8), 0x57415645)
  assert.equal(view.getUint16(20, true), 1)
  assert.equal(view.getUint16(22, true), 1)
  assert.equal(view.getUint32(24, true), 48000)
  assert.equal(view.getUint16(34, true), 16)
  assert.equal(view.getUint32(40, true), 10)
  assert.deepEqual(
    [44, 46, 48, 50, 52].map((offset) => view.getInt16(offset, true)),
    [-32768, -16384, 0, 16384, 32767],
  )
  assert.throws(() => encodeMonoWav([], 48000), /vazia/)
})

test('detecta formatos de áudio pelo conteúdo', () => {
  const cases = [
    [bufferOf(0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45), 'WAV'],
    [bufferOf(0x66, 0x4c, 0x61, 0x43), 'FLAC'],
    [bufferOf(0x4f, 0x67, 0x67, 0x53), 'OGG'],
    [bufferOf(0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70), 'M4A'],
    [bufferOf(0x49, 0x44, 0x33), 'MP3'],
    [bufferOf(0xff, 0xf3, 0x80, 0xc4), 'MP3'],
    [bufferOf(0xff, 0xf1, 0x50, 0x40), 'AAC'],
    [bufferOf(0x46, 0x4f, 0x52, 0x4d), null],
  ]

  for (const [buffer, expected] of cases) {
    assert.equal(detectAudioFormat(buffer), expected)
  }
})

test('importa formato reconhecido e preserva nome, formato e duração', async () => {
  const original = globalThis.OfflineAudioContext
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() {
      return { numberOfChannels: 2, duration: 1.25, sampleRate: 48000 }
    }
  }

  try {
    const file = new File([new Uint8Array([0x49, 0x44, 0x33, 0])], 'voz.mp3', {
      type: 'audio/mpeg',
    })
    const audio = await importAudio(file, limits)

    assert.equal(audio.name, 'voz.mp3')
    assert.equal(audio.format, 'MP3')
    assert.equal(audio.durationSeconds, 1.25)
    assert.equal(audio.blob, file)
  } finally {
    globalThis.OfflineAudioContext = original
  }
})

test('rejeita importação sem formato reconhecido e acima do limite', async () => {
  await assert.rejects(importAudio(new File([], 'empty.wav'), limits), /vazio/)
  await assert.rejects(
    importAudio(new File([new Uint8Array([1, 2, 3])], 'fake.wav'), limits),
    /WAV, MP3, FLAC, OGG ou M4A\/AAC/,
  )
  await assert.rejects(
    importAudio(new File([new Uint8Array(1025)], 'large.wav'), limits),
    /tamanho máximo/,
  )
})

test('rejeita falha de decodificação do navegador', async () => {
  const original = globalThis.OfflineAudioContext
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() {
      throw new Error('codec indisponível')
    }
  }

  try {
    await assert.rejects(
      importAudio(new File([bufferOf(0x49, 0x44, 0x33)], 'voz.mp3'), limits),
      /não conseguiu decodificar/,
    )
  } finally {
    globalThis.OfflineAudioContext = original
  }
})

test('rejeita áudio com mais de dois canais ou acima da duração', async () => {
  const original = globalThis.OfflineAudioContext

  globalThis.OfflineAudioContext = class {
    async decodeAudioData() {
      return { numberOfChannels: 3, duration: 1, sampleRate: 48000 }
    }
  }
  try {
    await assert.rejects(
      importAudio(new File([bufferOf(0x49, 0x44, 0x33)], 'voz.mp3'), limits),
      /mono ou estéreo/,
    )
  } finally {
    globalThis.OfflineAudioContext = original
  }

  globalThis.OfflineAudioContext = class {
    async decodeAudioData() {
      return { numberOfChannels: 1, duration: 31, sampleRate: 48000 }
    }
  }
  try {
    await assert.rejects(
      importAudio(new File([bufferOf(0x49, 0x44, 0x33)], 'voz.mp3'), limits),
      /até 30 segundos/,
    )
  } finally {
    globalThis.OfflineAudioContext = original
  }
})
