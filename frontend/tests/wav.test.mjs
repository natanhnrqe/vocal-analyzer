import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encodeMonoWav, importWav } from '../src/audio/wav.ts'

test('codifica amostras em WAV PCM mono de 16 bits na taxa da captura', async () => {
  const audio = encodeMonoWav([Float32Array.of(-1, -0.5), Float32Array.of(0, 0.5, 1)], 48000)
  const buffer = await audio.blob.arrayBuffer()
  const view = new DataView(buffer)

  assert.equal(audio.blob.type, 'audio/wav')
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

test('rejeita importação sem WAV e acima do limite antes de decodificar', async () => {
  const limits = { maxBytes: 32, maxSeconds: 30 }

  await assert.rejects(importWav(new File([], 'empty.wav'), limits), /vazio/)
  await assert.rejects(importWav(new File(['fake'], 'fake.wav'), limits), /WAV válido/)
  await assert.rejects(
    importWav(new File([new Uint8Array(33)], 'large.wav'), limits),
    /tamanho máximo/,
  )
})
