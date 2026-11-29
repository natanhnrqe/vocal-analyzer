import { useEffect, useRef, useState } from 'react'
import { captureMicrophone } from '../audio/microphone'
import type { AudioLimits, LabAudio } from '../audio/wav'

type RecordingState = 'idle' | 'opening' | 'recording' | 'stopping'

export function useMicrophone() {
  const [state, setState] = useState<RecordingState>('idle')
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const operation = useRef<AbortController | null>(null)
  const stopCapture = useRef<(() => void) | null>(null)

  useEffect(() => () => operation.current?.abort(), [])

  useEffect(() => {
    if (state !== 'recording') return
    const startedAt = performance.now()
    const timer = setInterval(() => setElapsedSeconds((performance.now() - startedAt) / 1000), 100)
    return () => clearInterval(timer)
  }, [state])

  async function start(limits: AudioLimits): Promise<LabAudio | null> {
    if (operation.current) return null
    const controller = new AbortController()
    operation.current = controller
    setElapsedSeconds(0)
    setState('opening')
    try {
      const capture = await captureMicrophone(limits, controller.signal)
      stopCapture.current = capture.stop
      setState('recording')
      return await capture.result
    } catch (error) {
      if (controller.signal.aborted) return null
      throw error
    } finally {
      operation.current = null
      stopCapture.current = null
      if (!controller.signal.aborted) setState('idle')
    }
  }

  function stop() {
    const finish = stopCapture.current
    if (!finish) return
    stopCapture.current = null
    setState('stopping')
    finish()
  }

  return { state, elapsedSeconds, start, stop }
}
