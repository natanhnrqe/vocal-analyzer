import type { PitchFrame } from '../../types/analysis'
import type { DetectionState, FrameDiagnostics, SessionDiagnosticsSnapshot } from './diagnostics.ts'

export const LIVE_MIN_HZ = 65
export const LIVE_MAX_OPTIONS_HZ = [1000, 1200] as const
export type LiveMaxHz = (typeof LIVE_MAX_OPTIONS_HZ)[number]

export const HISTORY_SECONDS = 10
export const STALE_PITCH_SECONDS = 0.12
export const BLOCK_SECONDS = 0.01
export const CAPTURE_BUFFERS = 4

export interface AudioBlock {
  sessionId: number
  origin: number
  firstSample: number
  samples: Float32Array<ArrayBuffer>
}

export interface LiveObservation {
  type: 'observation'
  state: DetectionState
  frame: PitchFrame
  rawHz: number | null
  /** Present only when the session was started with diagnostics enabled. */
  diagnostics?: FrameDiagnostics
}

export interface CaptureGap {
  type: 'gap'
  startSeconds: number
  endSeconds: number
}

export type LiveEvent = LiveObservation | CaptureGap

export type WorkerCommand =
  | {
      type: 'start'
      sessionId: number
      sourceRate: number
      maxHz: LiveMaxHz
      diagnostics?: boolean
      port: MessagePort
    }
  | { type: 'ack'; sessionId: number; firstSample: number }

export type WorkerUpdate =
  | { type: 'ready'; sessionId: number; score: 'yin-periodicity' }
  | {
      type: 'batch'
      sessionId: number
      firstSample: number
      events: LiveEvent[]
      processingMs: number
      diagnostics?: SessionDiagnosticsSnapshot
    }
