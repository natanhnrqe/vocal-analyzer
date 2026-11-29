import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'

const code = await readFile(
  new URL('../src/audio/live/pcmStream.worklet.js', import.meta.url),
  'utf8',
)

test('uses a fixed capture pool and reports the actual sample position after a stall', () => {
  const messages = []
  const toWorker = []
  let Processor
  const clock = vm.createContext({
    currentFrame: 128,
    Float32Array,
    AudioWorkletProcessor: class {
      port = { postMessage: (message) => messages.push(message) }
    },
    registerProcessor: (_id, value) => {
      Processor = value
    },
  })
  vm.runInContext(code, clock)
  const worklet = new Processor({
    processorOptions: { sessionId: 31, blockLength: 4, buffers: 4 },
  })
  const channel = {
    postMessage: (data, transfer) => toWorker.push(structuredClone(data, { transfer })),
  }
  worklet.port.onmessage({ data: { type: 'connect', port: channel } })
  worklet.process([[new Float32Array(24)]])
  assert.deepEqual(messages, [128])
  assert.equal(toWorker.length, 4)
  assert.deepEqual(
    toWorker.map((block) => block.firstSample),
    [128, 132, 136, 140],
  )
  clock.currentFrame = 152
  worklet.process([[new Float32Array(8)]])
  assert.equal(toWorker.length, 4)

  channel.onmessage({ data: toWorker[0].samples })
  clock.currentFrame = 160
  worklet.process([[Float32Array.of(1, 2, 3, 4)]])
  assert.equal(toWorker.length, 5)
  assert.equal(toWorker[4].origin, 128)
  assert.equal(toWorker[4].firstSample, 160)
  assert.deepEqual(Array.from(toWorker[4].samples), [1, 2, 3, 4])

  channel.onmessage({ data: toWorker[1].samples })
  clock.currentFrame = 164
  worklet.process([[Float32Array.of(8, 9)]])
  worklet.port.onmessage({ data: { type: 'mute', muted: true } })
  clock.currentFrame = 166
  worklet.process([[new Float32Array(6)]])
  worklet.port.onmessage({ data: { type: 'mute', muted: false } })
  clock.currentFrame = 172
  worklet.process([[Float32Array.of(5, 6, 7, 8)]])
  assert.equal(toWorker[5].firstSample, 172)
  assert.deepEqual(Array.from(toWorker[5].samples), [5, 6, 7, 8])
})
