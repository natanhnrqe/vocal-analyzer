import type { PitchFrame } from '../../types/analysis'

const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']
const A4_FREQUENCY_HZ = 440
const A4_MIDI = 69
const SEMITONES_PER_OCTAVE = 12

export const REFERENCE_NOTES = {
  E2: 40,
  A2: 45,
  A3: 57,
  D4: 62,
  A4: 69,
  E5: 76,
  A5: 81,
}

export function midiToFrequency(midi: number): number {
  return A4_FREQUENCY_HZ * 2 ** ((midi - A4_MIDI) / SEMITONES_PER_OCTAVE)
}

export function positiveNumber(value: string): number | null {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : null
}

interface NoteDescription {
  name: string
  octave: number
  midi: number
  cents: number
}

interface PitchSummary {
  frequencyHz: number | null
  note: NoteDescription | null
  voicedCount: number
  voicedPercent: number | null
  meanConfidence: number | null
}

export function centsFromReference(frequencyHz: number, referenceHz: number): number {
  return 1200 * (Math.log2(frequencyHz) - Math.log2(referenceHz))
}

export function describeFrequency(frequencyHz: number): NoteDescription {
  const exactMidi = A4_MIDI + centsFromReference(frequencyHz, A4_FREQUENCY_HZ) / 100
  const midi = Math.round(exactMidi)
  return {
    name: NOTE_NAMES[((midi % SEMITONES_PER_OCTAVE) + SEMITONES_PER_OCTAVE) % SEMITONES_PER_OCTAVE],
    octave: Math.floor(midi / SEMITONES_PER_OCTAVE) - 1,
    midi,
    cents: (exactMidi - midi) * 100,
  }
}

export function summarizePitch(frames: PitchFrame[]): PitchSummary {
  const voiced = frames.filter((frame) => frame.voiced)
  const frequencies = voiced.map((frame) => frame.frequencyHz).sort((a, b) => a - b)
  const middle = Math.floor(frequencies.length / 2)
  const frequencyHz =
    frequencies.length === 0
      ? null
      : (frequencies[middle] + frequencies[Math.floor((frequencies.length - 1) / 2)]) / 2

  return {
    frequencyHz,
    note: frequencyHz === null ? null : describeFrequency(frequencyHz),
    voicedCount: voiced.length,
    voicedPercent: frames.length ? (100 * voiced.length) / frames.length : null,
    meanConfidence: voiced.length
      ? voiced.reduce((total, frame) => total + frame.confidence, 0) / voiced.length
      : null,
  }
}
