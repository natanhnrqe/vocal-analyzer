import { useCallback, useEffect, useRef, useState } from 'react'
import { openLiveCapture } from '../audio/live/capture'
import { createLiveHistory, type LiveReadout } from '../audio/live/history'
import {
  createPitchPresenter,
  type PitchPresentation,
  type PitchPresenterOptions,
} from '../audio/live/pitchPresentation'
import type { LiveMaxHz } from '../audio/live/protocol'

type Phase = 'idle' | 'opening' | 'listening' | 'stopped' | 'failed'

export function useLivePitch(options: PitchPresenterOptions = {}) {
  const [history] = useState(createLiveHistory)
  const [presenter] = useState(() => createPitchPresenter(options))
  const capture = useRef<ReturnType<typeof openLiveCapture> | null>(null)
  const stoppedAt = useRef(0)
  const [phase, setPhase] = useState<Phase>('idle')
  const [readout, setReadout] = useState<LiveReadout>(null)
  const [presentation, setPresentation] = useState<PitchPresentation>(() =>
    presenter.present(null, 0),
  )
  const [error, setError] = useState<string | null>(null)

  const timeSeconds = useCallback(() => capture.current?.timeSeconds() ?? stoppedAt.current, [])

  const release = useCallback(() => {
    if (!capture.current) return
    stoppedAt.current = capture.current.timeSeconds()
    capture.current.stop()
    capture.current = null
    history.finish(stoppedAt.current)
  }, [history])

  useEffect(() => release, [release])

  const stop = useCallback(() => {
    release()
    presenter.reset()
    setReadout(null)
    setPresentation(presenter.present(null, 0))
    setPhase('stopped')
  }, [release, presenter])

  useEffect(() => {
    if (phase !== 'opening' && phase !== 'listening') return
    function handleVisibility() {
      if (document.hidden) stop()
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [phase, stop])

  useEffect(() => {
    if (phase !== 'listening') return
    let request: number
    let previous: LiveReadout = null
    let previousState: PitchPresentation['state'] | null = null
    function update() {
      const now = timeSeconds()
      history.trim(now)
      const latest = history.current(now)
      const next = presenter.present(latest, now)
      if (latest !== previous || next.state !== previousState) {
        previous = latest
        previousState = next.state
        setReadout(latest)
        setPresentation(next)
      }
      request = requestAnimationFrame(update)
    }
    request = requestAnimationFrame(update)
    return () => cancelAnimationFrame(request)
  }, [phase, timeSeconds, history, presenter])

  function start(maxHz: LiveMaxHz) {
    if (capture.current) return
    history.clear()
    presenter.reset()
    stoppedAt.current = 0
    setReadout(null)
    setPresentation(presenter.present(null, 0))
    setError(null)
    setPhase('opening')

    function fail(reason: unknown) {
      release()
      presenter.reset()
      setReadout(null)
      setPresentation(presenter.present(null, 0))
      setError(reason instanceof Error ? reason.message : 'Não foi possível iniciar o monitor.')
      setPhase('failed')
    }
    try {
      capture.current = openLiveCapture(maxHz, {
        onReady: () => setPhase('listening'),
        onEvents: (events) => {
          // A gap invalidates the previous pitch even when the same batch
          // already carries uncertain frames from the post-gap warm-up.
          if (events.some((event) => event.type === 'gap')) presenter.reset()
          history.append(events, timeSeconds())
        },
        onFailure: fail,
      })
    } catch (reason) {
      fail(reason)
    }
  }

  return { phase, readout, presentation, error, history, timeSeconds, start, stop }
}
