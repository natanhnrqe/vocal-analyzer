import type { AudioBlock, WorkerCommand, WorkerUpdate } from './protocol'
import { createStreamingPitch } from './streamingPitch'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<WorkerCommand>) => void
  postMessage: (update: WorkerUpdate) => void
}

let acknowledge: ((firstSample: number) => void) | null = null
let sessionId: number | null = null

scope.onmessage = ({ data }) => {
  if (data.type === 'ack') {
    if (data.sessionId === sessionId) acknowledge?.(data.firstSample)
    return
  }
  if (sessionId !== null) return
  sessionId = data.sessionId
  const { port, sourceRate, maxHz, diagnostics } = data
  const stream = createStreamingPitch(sessionId, sourceRate, maxHz, { diagnostics })
  const pending = new Map<number, Float32Array<ArrayBuffer>>()
  let batches = 0

  function returnBuffer(samples: Float32Array<ArrayBuffer>) {
    port.postMessage(samples, [samples.buffer])
  }

  acknowledge = (firstSample) => {
    const samples = pending.get(firstSample)
    if (!samples) return
    pending.delete(firstSample)
    returnBuffer(samples)
  }
  port.onmessage = ({ data: block }: MessageEvent<AudioBlock>) => {
    const start = performance.now()
    const events = stream.push(block)
    if (events.length === 0) {
      returnBuffer(block.samples)
      return
    }
    // The worklet gets its buffer back after the UI consumes the batch. This
    // bounds both message queues even if the UI thread stops responding.
    pending.set(block.firstSample, block.samples)
    const update: Extract<WorkerUpdate, { type: 'batch' }> = {
      type: 'batch',
      sessionId: block.sessionId,
      firstSample: block.firstSample,
      processingMs: performance.now() - start,
      events,
    }
    // Diagnostics are opt-in and summarized roughly twice per second so the
    // worker never floods the main thread with per-frame metrics.
    if (diagnostics) {
      batches++
      if (batches % 50 === 0) {
        const snapshot = stream.diagnosticsSnapshot()
        if (snapshot) update.diagnostics = snapshot
      }
    }
    scope.postMessage(update)
  }
  scope.postMessage({ type: 'ready', sessionId, score: 'yin-periodicity' })
}
