import { useEffect, useState, useSyncExternalStore } from 'react'
import { openLiveCapture } from '../../audio/live/capture'
import { createSongSession } from './songSession'

export function useSongSession(audioUrl: string, trackDuration: number, initialPosition = 0) {
  const [session] = useState(() =>
    createSongSession({ audioUrl, trackDuration, initialPosition, openCapture: openLiveCapture }),
  )
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot)
  const ticking = state.phase === 'playing' || state.draining

  useEffect(() => {
    function onVisibility() {
      if (document.hidden) session.handleHidden()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      session.dispose()
    }
  }, [session])

  useEffect(() => {
    if (!ticking) return
    let frame = 0
    function advance(now: number) {
      session.advance(now)
      frame = requestAnimationFrame(advance)
    }
    frame = requestAnimationFrame(advance)
    return () => cancelAnimationFrame(frame)
  }, [session, ticking])

  return {
    ...session,
    ...state,
    microphoneActive:
      state.microphone === 'opening' ||
      state.microphone === 'ready' ||
      state.microphone === 'muted',
  }
}
