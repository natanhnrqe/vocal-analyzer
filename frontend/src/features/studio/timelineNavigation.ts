import { clamp } from '../library/pianoRollModel.ts'

export interface TimelineWindow {
  left: number
  width: number
  start: number
  end: number
}

export function timeAtPointer(window: TimelineWindow, clientX: number) {
  const fraction = clamp((clientX - window.left) / Math.max(1, window.width), 0, 1)
  return window.start + fraction * (window.end - window.start)
}

export function startRulerGesture(window: TimelineWindow, clientX: number, position: number) {
  const cursor =
    window.left + ((position - window.start) / (window.end - window.start)) * window.width
  const offset = clientX - cursor
  const nearPlayhead = position >= window.start && position <= window.end && Math.abs(offset) <= 7
  return { window, clientX, offset: nearPlayhead ? offset : 0 }
}

export function rulerMovement(gesture: ReturnType<typeof startRulerGesture>, clientX: number) {
  return {
    crossedThreshold: Math.abs(clientX - gesture.clientX) >= 3,
    time: timeAtPointer(gesture.window, clientX - gesture.offset),
  }
}

export function overviewGrabOffset(seconds: number, start: number, span: number) {
  return seconds >= start && seconds <= start + span ? seconds - start : span / 2
}
