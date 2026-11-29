/* global AudioWorkletProcessor, registerProcessor */

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super()
    this.remaining = processorOptions.maxSamples
    this.chunk = new Float32Array(4096)
    this.used = 0
    this.active = true
    this.port.onmessage = () => this.finish()
  }

  flush() {
    if (this.used === 0) return
    const samples = this.used === this.chunk.length ? this.chunk : this.chunk.slice(0, this.used)
    this.port.postMessage(samples, [samples.buffer])
    this.chunk = new Float32Array(4096)
    this.used = 0
  }

  finish() {
    if (!this.active) return
    this.active = false
    this.flush()
    this.port.postMessage('done')
  }

  process(inputs) {
    if (!this.active) return false
    const input = inputs[0][0]
    if (!input) return true

    let offset = 0
    while (offset < input.length && this.remaining > 0) {
      const length = Math.min(input.length - offset, this.chunk.length - this.used, this.remaining)
      this.chunk.set(input.subarray(offset, offset + length), this.used)
      this.used += length
      this.remaining -= length
      offset += length
      if (this.used === this.chunk.length) this.flush()
    }
    if (this.remaining === 0) this.finish()
    return this.active
  }
}

registerProcessor('pcm-capture', PcmCaptureProcessor)
