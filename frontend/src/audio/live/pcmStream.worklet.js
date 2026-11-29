/* global AudioWorkletProcessor, registerProcessor, currentFrame */

class PcmStreamProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions: { sessionId, blockLength, buffers } }) {
    super()
    this.sessionId = sessionId
    this.pool = Array.from({ length: buffers }, () => new Float32Array(blockLength))
    this.channel = null
    this.origin = null
    this.previousEnd = null
    this.block = null
    this.used = 0
    this.muted = false
    this.port.onmessage = ({ data }) => {
      if (data.type === 'connect') {
        this.channel = data.port
        this.channel.onmessage = ({ data: buffer }) => this.pool.push(buffer)
      } else if (data.type === 'mute') {
        this.muted = data.muted
        if (this.muted) this.discardPartial()
      }
    }
  }

  discardPartial() {
    if (this.block) this.pool.push(this.block)
    this.block = null
    this.used = 0
    this.previousEnd = null
  }

  process(inputs) {
    if (!this.channel) return true
    if (this.origin === null) {
      this.origin = currentFrame
      this.port.postMessage(this.origin)
    }

    const input = inputs[0][0]
    if (this.muted || !input || this.previousEnd !== currentFrame) this.discardPartial()
    if (this.muted || !input) return true
    this.previousEnd = currentFrame + input.length

    let offset = 0
    while (offset < input.length) {
      if (!this.block) {
        this.block = this.pool.pop()
        // The audio clock keeps advancing while there is no free buffer.
        if (!this.block) break
        this.firstSample = currentFrame + offset
      }
      const length = Math.min(input.length - offset, this.block.length - this.used)
      this.block.set(input.subarray(offset, offset + length), this.used)
      offset += length
      this.used += length
      if (this.used === this.block.length) {
        this.channel.postMessage(
          {
            sessionId: this.sessionId,
            origin: this.origin,
            firstSample: this.firstSample,
            samples: this.block,
          },
          [this.block.buffer],
        )
        this.block = null
        this.used = 0
      }
    }
    return true
  }
}

registerProcessor('pcm-stream', PcmStreamProcessor)
