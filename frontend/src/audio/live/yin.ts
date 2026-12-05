import { LIVE_MIN_HZ } from './protocol.ts'
import type { AcceptanceReason, DetectionReason, DetectionState } from './diagnostics.ts'

/**
 * Entrada em `tracking`: periodicity >= 0.84. Saída: periodicity < 0.78.
 * A faixa intermediária só mantém o tracking quando a frequência continua
 * próxima da última frequência aceita. Assim uma nota sustentada não pisca
 * quando a periodicidade oscila alguns centésimos ao redor de 0.84.
 */
export const ENTER_PERIODICITY = 0.84
export const EXIT_PERIODICITY = 0.78
/**
 * Confirmação temporal curta para entrar em tracking quando a periodicidade
 * fica logo abaixo de 0.84 por vários frames seguidos. Não é um novo limiar
 * isolado: exige três frames consecutivos com periodicidade >= 0.80 e
 * frequência consistente. Ruído não chega perto desse valor.
 */
const CONFIRM_PERIODICITY = EXIT_PERIODICITY
const CONFIRM_FRAMES = 3
const HYSTERESIS_MAX_CENTS = 100

/**
 * Correção de oitava para cima: quando o candidato escolhido é um harmônico,
 * procuramos um vale em ~2x o lag. Ele só é aceito se o sinal realmente tiver
 * energia na frequência mais grave. Isso evita transformar um tom puro em uma
 * oitava abaixo, porque um tom puro não tem energia no subharmônico.
 */
const SUBHARMONIC_ENERGY_RATIO = 0.05
const SUBHARMONIC_PEAK_RATIO = 2
const SUBHARMONIC_PERIODICITY_TOLERANCE = 0.1
const SUBHARMONIC_MAX_STEPS = 3
const SUBHARMONIC_LAG_TOLERANCE = 0.04
/**
 * Um candidato em T/2 que é period doubling não tem série harmônica própria:
 * o terceiro harmônico do candidato (3f) é praticamente vazio, enquanto o
 * dobro da frequência (2f) concentra a energia. Já uma nota grave legítima,
 * mesmo com fundamental fraca, mantém 3f audível. O limiar separa os ataques
 * reais (0,05–0,12) de notas graves sintéticas (0,25–0,30).
 */
const PERIOD_DOUBLING_ODD_RATIO = 0.18

/**
 * Ao desempatar candidatos, preferimos o menor lag (a frequência mais aguda).
 * A tolerância precisa cobrir o erro de grade de amostragem: para notas agudas
 * com período não inteiro (ex.: 988 Hz, período 22,32), o vale em 3T se alinha
 * melhor à grade e fica ~0,02 mais periódico que o vale em T. Com 0,02 o YIN
 * escolhia 3T/6T e reportava uma oitava (ou duas) abaixo.
 */
const PRIMARY_TIE_TOLERANCE = 0.06
/** Parabolic interpolation can land a 65 Hz note a few cents below 65. */
const FREQUENCY_BOUNDARY_TOLERANCE_HZ = 0.5

/**
 * Piso de ruído adaptativo. Valores em dBFS medidos após a decimação.
 *
 * - O piso começa conservador (-70 dBFS) para não engolir uma nota no início.
 * - Sobe somente em frames sem pitch confiável, estáveis e com periodicidade
 *   baixa (ruído), com taxa limitada.
 * - Cai rápido quando o nível ambiente diminui.
 * - O teto de -48 dBFS impede que ruído realmente alto seja tratado como
 *   silêncio; acima disso o estado continua `uncertain`.
 */
const INITIAL_NOISE_FLOOR_DBFS = -70
const MIN_NOISE_FLOOR_DBFS = -90
const MAX_NOISE_FLOOR_DBFS = -48
const ACTIVITY_MARGIN_DB = 8
const QUIET_MARGIN_DB = 4
const FLOOR_TRACK_RANGE_DB = 40
const FLOOR_RISE_DB_PER_FRAME = 0.5
const FLOOR_AMBIGUOUS_RISE_DB_PER_FRAME = 0.05
const FLOOR_QUIET_RISE_DB_PER_FRAME = 0.1
const FLOOR_FALL_DB_PER_FRAME = 2
const NOISE_PERIODICITY = 0.5
const STABLE_LEVEL_DB = 3
const LEVEL_EMA_WEIGHT = 0.05
/**
 * Semear o piso com o ruído ambiente nos primeiros quadros. O piso inicial
 * conservador (-70 dBFS) protege uma nota que comece junto com a captura, mas
 * num microfone com ruído de sala em ~-56 dBFS ele mantém o monitor em
 * `uncertain` por ~0,5 s antes de adaptar. Como a adaptação é lenta de
 * propósito, os primeiros quadros com periodicidade claramente de ruído podem
 * fixar o piso no nível observado. O limite de nível evita engolir um ataque
 * audível, e a janela curta garante que isso nunca acontece durante o canto.
 */
const BOOTSTRAP_FRAMES = 8
const BOOTSTRAP_SEED_MAX_DBFS = -45

interface Trough {
  lag: number
  hz: number
  periodicity: number
}

export interface YinResult {
  state: DetectionState
  frequencyHz: number | null
  periodicity: number
  reason: DetectionReason | null
  rmsDbfs: number
  centralRmsDbfs: number
  fullRmsDbfs: number
  candidateHz: number | null
  candidateLag: number | null
  candidatePeriodicity: number
  chosenPeriodicity: number
  previousHz: number | null
  centsFromPrevious: number | null
  acceptedBy: AcceptanceReason | null
  noiseFloorDbfs: number
  activityThresholdDbfs: number
  quietThresholdDbfs: number
}

interface ResultDetails {
  candidatePeriodicity?: number
  chosenPeriodicity?: number
  previousHz?: number | null
  centsFromPrevious?: number | null
  acceptedBy?: AcceptanceReason | null
}

/**
 * Evidência para decidir se o candidato em T/2 é period doubling (dobro do
 * período) ou uma nota grave real. Exportada para testar a regra sem depender
 * de uma gravação específica.
 */
export interface OctaveEvidence {
  lowPeriodicity: number
  highPeriodicity: number
  lowMagnitude: number
  highMagnitude: number
  lowPeakRatio: number
  highPeakRatio: number
  oddRatio: number
}

export function shouldResolvePeriodDoubling(evidence: OctaveEvidence): boolean {
  return (
    evidence.highPeriodicity >= EXIT_PERIODICITY &&
    evidence.highPeriodicity >= evidence.lowPeriodicity - SUBHARMONIC_PERIODICITY_TOLERANCE &&
    evidence.highMagnitude >= evidence.lowMagnitude * SUBHARMONIC_ENERGY_RATIO &&
    evidence.lowPeakRatio < SUBHARMONIC_PEAK_RATIO &&
    evidence.highPeakRatio >= SUBHARMONIC_PEAK_RATIO &&
    evidence.oddRatio < PERIOD_DOUBLING_ODD_RATIO
  )
}

// YIN cumulative mean normalized difference (de Cheveigné and Kawahara, 2002).
// Use the same number of sample pairs for each lag, and reuse the scratch array.
export function createYin(rate: number, windowSize: number, maxHz: number) {
  const firstLag = Math.max(2, Math.floor(rate / (1.15 * maxHz)))
  const lastLag = Math.ceil(rate / LIVE_MIN_HZ) + 1
  const pairs = windowSize - lastLag
  const differences = new Float64Array(lastLag + 1)
  const energyLength = Math.round(rate * 0.012)
  const energyStart = Math.floor((windowSize - energyLength) / 2)
  // Hann window for the Goertzel comparison only. It keeps the spectral
  // leakage of a pure tone below the subharmonic threshold.
  const hann = new Float32Array(windowSize)
  for (let i = 0; i < windowSize; i++) {
    hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (windowSize - 1))
  }

  let noiseFloorDbfs = INITIAL_NOISE_FLOOR_DBFS
  let active = false
  let levelEma: number | null = null
  let tracking = false
  let hysteresisHz: number | null = null
  let lastAcceptedHz: number | null = null
  let confirmCount = 0
  let confirmHz: number | null = null
  let framesObserved = 0

  differences[0] = 1

  function reset() {
    noiseFloorDbfs = INITIAL_NOISE_FLOOR_DBFS
    active = false
    levelEma = null
    tracking = false
    hysteresisHz = null
    lastAcceptedHz = null
    confirmCount = 0
    confirmHz = null
    framesObserved = 0
  }

  function rmsDbfs(window: Float32Array, start: number, length: number): number {
    let mean = 0
    for (let i = start; i < start + length; i++) mean += window[i]
    mean /= length
    let energy = 0
    for (let i = start; i < start + length; i++) {
      const value = window[i] - mean
      energy += value * value
    }
    const rms = Math.sqrt(energy / length)
    return 20 * Math.log10(Math.max(rms, 1e-12))
  }

  // Goertzel magnitude at one frequency. Used only to compare a candidate with
  // its subharmonic; the YIN estimate itself is unchanged.
  function magnitude(window: Float32Array, hz: number): number {
    if (hz <= 0 || hz >= rate / 2) return 0
    const omega = (2 * Math.PI * hz) / rate
    const coefficient = 2 * Math.cos(omega)
    let s1 = 0
    let s2 = 0
    for (let i = 0; i < windowSize; i++) {
      const s0 = window[i] * hann[i] + coefficient * s1 - s2
      s2 = s1
      s1 = s0
    }
    const power = s1 * s1 + s2 * s2 - coefficient * s1 * s2
    return Math.sqrt(Math.max(0, power))
  }

  // A real subharmonic is a spectral peak. Broadband noise raises all bins
  // together, so the center is not higher than its neighbours.
  function peakRatio(window: Float32Array, hz: number): number {
    const center = magnitude(window, hz)
    const lower = magnitude(window, hz * 0.8)
    const upper = magnitude(window, hz * 1.2)
    return center / Math.max(lower, upper, 1e-12)
  }

  function adaptFloor(levelDbfs: number, maxRise: number) {
    const delta = levelDbfs - noiseFloorDbfs
    if (delta > 0) noiseFloorDbfs += Math.min(maxRise, delta * 0.1)
    else noiseFloorDbfs += Math.max(-FLOOR_FALL_DB_PER_FRAME, delta * 0.25)
    noiseFloorDbfs = Math.min(MAX_NOISE_FLOOR_DBFS, Math.max(MIN_NOISE_FLOOR_DBFS, noiseFloorDbfs))
  }

  function adaptUncertainFloor(periodicity: number, levelDbfs: number, stable: boolean) {
    const delta = levelDbfs - noiseFloorDbfs
    if (delta <= 0) {
      adaptFloor(levelDbfs, 0)
      return
    }
    if (
      framesObserved <= BOOTSTRAP_FRAMES &&
      periodicity < NOISE_PERIODICITY &&
      levelDbfs <= BOOTSTRAP_SEED_MAX_DBFS &&
      delta <= FLOOR_TRACK_RANGE_DB
    ) {
      // Ruído de sala no início: fixa o piso no nível observado em vez de
      // esperar dezenas de quadros de adaptação lenta. Só acontece antes de
      // qualquer nota e apenas para níveis baixos. Não exige `stable`: a EMA
      // ainda está convergindo nos primeiros quadros.
      noiseFloorDbfs = Math.min(MAX_NOISE_FLOOR_DBFS, Math.max(MIN_NOISE_FLOOR_DBFS, levelDbfs))
      return
    }
    if (!stable || delta > FLOOR_TRACK_RANGE_DB) return
    if (periodicity < NOISE_PERIODICITY) {
      adaptFloor(levelDbfs, FLOOR_RISE_DB_PER_FRAME)
    } else if (periodicity < ENTER_PERIODICITY) {
      adaptFloor(levelDbfs, FLOOR_AMBIGUOUS_RISE_DB_PER_FRAME)
    }
  }

  function result(
    state: DetectionState,
    frequencyHz: number | null,
    periodicity: number,
    reason: DetectionReason | null,
    levelDbfs: number,
    centralDbfs: number,
    fullDbfs: number,
    candidateHz: number | null,
    candidateLag: number | null,
    details: ResultDetails = {},
  ): YinResult {
    return {
      state,
      frequencyHz,
      periodicity,
      reason,
      rmsDbfs: levelDbfs,
      centralRmsDbfs: centralDbfs,
      fullRmsDbfs: fullDbfs,
      candidateHz,
      candidateLag,
      candidatePeriodicity: details.candidatePeriodicity ?? 0,
      chosenPeriodicity: details.chosenPeriodicity ?? 0,
      previousHz: details.previousHz === undefined ? lastAcceptedHz : details.previousHz,
      centsFromPrevious:
        details.centsFromPrevious === undefined
          ? candidateHz !== null && lastAcceptedHz !== null
            ? 1200 * Math.log2(candidateHz / lastAcceptedHz)
            : null
          : details.centsFromPrevious,
      acceptedBy: details.acceptedBy ?? null,
      noiseFloorDbfs,
      activityThresholdDbfs: noiseFloorDbfs + ACTIVITY_MARGIN_DB,
      quietThresholdDbfs: noiseFloorDbfs + QUIET_MARGIN_DB,
    }
  }

  function primaryTrough(troughs: Trough[]): Trough | null {
    if (troughs.length === 0) return null
    let best = troughs[0]
    for (const trough of troughs) {
      if (trough.periodicity > best.periodicity) best = trough
    }
    // Among near-equal candidates, prefer the shortest lag. This mirrors the
    // traditional first-trough YIN choice and avoids reporting 2T (an octave
    // below) for a pure tone, where both T and 2T are periodic.
    let chosen = best
    for (const trough of troughs) {
      if (trough.periodicity < best.periodicity - PRIMARY_TIE_TOLERANCE) continue
      if (trough.lag < chosen.lag) chosen = trough
    }
    return chosen
  }

  function inRange(hz: number): boolean {
    return (
      hz >= LIVE_MIN_HZ - FREQUENCY_BOUNDARY_TOLERANCE_HZ &&
      hz <= maxHz + FREQUENCY_BOUNDARY_TOLERANCE_HZ
    )
  }

  function findSubharmonic(troughs: Trough[], chosen: Trough): Trough | null {
    const targetLag = chosen.lag * 2
    const tolerance = Math.max(2, targetLag * SUBHARMONIC_LAG_TOLERANCE)
    let best: Trough | null = null
    for (const trough of troughs) {
      if (!inRange(trough.hz)) continue
      if (Math.abs(trough.lag - targetLag) > tolerance) continue
      if (trough.periodicity < EXIT_PERIODICITY) continue
      if (trough.periodicity < chosen.periodicity - SUBHARMONIC_PERIODICITY_TOLERANCE) continue
      if (best === null || trough.periodicity > best.periodicity) best = trough
    }
    return best
  }

  // Onset period doubling: the waveform can repeat every two periods, so the
  // trough at 2T looks more periodic than the one at T and the low trough wins.
  // Unlike a real low note, the double-period candidate has no spectral peak of
  // its own, the octave above does, and its odd harmonics (3f) are empty. A
  // genuine low note keeps its harmonic series even when the fundamental is
  // weaker than the second harmonic.
  function findPeriodDoubling(
    window: Float32Array,
    troughs: Trough[],
    chosen: Trough,
  ): Trough | null {
    if (chosen.hz * 2 > maxHz) return null
    const targetLag = chosen.lag / 2
    const tolerance = Math.max(2, targetLag * SUBHARMONIC_LAG_TOLERANCE)
    let best: Trough | null = null
    for (const trough of troughs) {
      if (!inRange(trough.hz)) continue
      if (Math.abs(trough.lag - targetLag) > tolerance) continue
      if (best === null || trough.periodicity > best.periodicity) best = trough
    }
    if (best === null) return null
    const evidence: OctaveEvidence = {
      lowPeriodicity: chosen.periodicity,
      highPeriodicity: best.periodicity,
      lowMagnitude: magnitude(window, chosen.hz),
      highMagnitude: magnitude(window, best.hz),
      lowPeakRatio: peakRatio(window, chosen.hz),
      highPeakRatio: peakRatio(window, best.hz),
      oddRatio:
        chosen.hz * 3 >= rate / 2
          ? Number.POSITIVE_INFINITY
          : magnitude(window, chosen.hz * 3) / Math.max(1e-12, magnitude(window, chosen.hz * 2)),
    }
    return shouldResolvePeriodDoubling(evidence) ? best : null
  }

  function estimate(window: Float32Array): YinResult {
    const centralDbfs = rmsDbfs(window, energyStart, energyLength)
    const fullDbfs = rmsDbfs(window, 0, windowSize)
    const levelDbfs = Math.max(centralDbfs, fullDbfs)
    levelEma = levelEma === null ? levelDbfs : levelEma + (levelDbfs - levelEma) * LEVEL_EMA_WEIGHT
    const stable = Math.abs(levelDbfs - levelEma) <= STABLE_LEVEL_DB
    framesObserved++

    const enterDbfs = noiseFloorDbfs + ACTIVITY_MARGIN_DB
    const exitDbfs = noiseFloorDbfs + QUIET_MARGIN_DB
    if (!active) {
      if (levelDbfs >= enterDbfs) active = true
    } else if (levelDbfs <= exitDbfs) {
      active = false
    }

    if (!active) {
      adaptFloor(levelDbfs, FLOOR_QUIET_RISE_DB_PER_FRAME)
      tracking = false
      hysteresisHz = null
      lastAcceptedHz = null
      confirmCount = 0
      confirmHz = null
      return result('quiet', null, 0, 'quiet-energy', levelDbfs, centralDbfs, fullDbfs, null, null)
    }

    let sum = 0
    for (let lag = 1; lag <= lastLag; lag++) {
      let difference = 0
      for (let i = 0; i < pairs; i++) {
        const delta = window[i] - window[i + lag]
        difference += delta * delta
      }
      sum += difference
      differences[lag] = sum > 0 ? (difference * lag) / sum : 1
    }

    let bestDifference = 1
    const troughs: Trough[] = []
    for (let lag = firstLag; lag < lastLag; lag++) {
      const left = differences[lag - 1]
      const center = differences[lag]
      const right = differences[lag + 1]
      bestDifference = Math.min(bestDifference, center)
      if (center >= left || center > right) continue

      const shift = (left - right) / (2 * (left - 2 * center + right))
      const hz = rate / (lag + shift)
      troughs.push({ lag, hz, periodicity: 1 - center })
    }
    const periodicity = 1 - bestDifference

    const inRangeTroughs = troughs.filter((trough) => inRange(trough.hz))
    const bestOverall = primaryTrough(troughs)
    const bestInRange = primaryTrough(inRangeTroughs)

    if (bestOverall === null) {
      adaptUncertainFloor(periodicity, levelDbfs, stable)
      tracking = false
      hysteresisHz = null
      confirmCount = 0
      confirmHz = null
      return result(
        'uncertain',
        null,
        periodicity,
        'no-trough',
        levelDbfs,
        centralDbfs,
        fullDbfs,
        null,
        null,
      )
    }

    if (bestInRange === null) {
      adaptUncertainFloor(periodicity, levelDbfs, stable)
      tracking = false
      hysteresisHz = null
      confirmCount = 0
      confirmHz = null
      return result(
        'uncertain',
        null,
        periodicity,
        'out-of-range',
        levelDbfs,
        centralDbfs,
        fullDbfs,
        bestOverall.hz,
        bestOverall.lag,
      )
    }

    // When the strongest trough is outside the visible range, an in-range
    // trough is only credible if the signal really carries energy at that
    // lower frequency. A pure tone above maxHz has almost no energy at half
    // its frequency, while a low fundamental with a strong harmonic does.
    if (!inRange(bestOverall.hz)) {
      const ratio =
        magnitude(window, bestInRange.hz) / Math.max(1e-12, magnitude(window, bestOverall.hz))
      if (
        ratio < SUBHARMONIC_ENERGY_RATIO ||
        peakRatio(window, bestInRange.hz) < SUBHARMONIC_PEAK_RATIO
      ) {
        adaptUncertainFloor(periodicity, levelDbfs, stable)
        tracking = false
        hysteresisHz = null
        confirmCount = 0
        confirmHz = null
        return result(
          'uncertain',
          null,
          periodicity,
          'out-of-range',
          levelDbfs,
          centralDbfs,
          fullDbfs,
          bestOverall.hz,
          bestOverall.lag,
        )
      }
    }

    let chosen = bestInRange
    const doubling = findPeriodDoubling(window, troughs, chosen)
    if (doubling !== null) chosen = doubling
    for (let step = 0; step < SUBHARMONIC_MAX_STEPS; step++) {
      const subharmonic = findSubharmonic(troughs, chosen)
      if (subharmonic === null) break
      const ratio =
        magnitude(window, subharmonic.hz) / Math.max(1e-12, magnitude(window, chosen.hz))
      if (
        ratio < SUBHARMONIC_ENERGY_RATIO ||
        peakRatio(window, subharmonic.hz) < SUBHARMONIC_PEAK_RATIO
      ) {
        break
      }
      chosen = subharmonic
    }

    const previousHz = lastAcceptedHz
    const centsFromPrevious = previousHz === null ? null : 1200 * Math.log2(chosen.hz / previousHz)
    const nearPrevious =
      hysteresisHz !== null &&
      centsFromPrevious !== null &&
      Math.abs(centsFromPrevious) <= HYSTERESIS_MAX_CENTS
    // O vale mais periódico é a evidência primária; a correção de oitava é
    // validada separadamente por energia e picos espectrais. Usar a
    // periodicidade do candidato corrigido rejeitava ataques válidos de
    // period doubling, cujo vale em 2T é justamente o mais periódico.
    const strong = bestInRange.periodicity >= ENTER_PERIODICITY
    const confirmed = tracking && chosen.periodicity >= EXIT_PERIODICITY && nearPrevious
    const confirming =
      !tracking &&
      chosen.periodicity >= CONFIRM_PERIODICITY &&
      (confirmHz === null ||
        Math.abs(1200 * Math.log2(chosen.hz / confirmHz)) <= HYSTERESIS_MAX_CENTS)
    if (confirming) {
      confirmCount++
      confirmHz = chosen.hz
    } else {
      confirmCount = 0
      confirmHz = null
    }

    let acceptedBy: AcceptanceReason | null = null
    if (strong) acceptedBy = 'strong'
    else if (confirmed) acceptedBy = 'confirmed'
    else if (confirmCount >= CONFIRM_FRAMES) acceptedBy = 'confirming'

    if (acceptedBy === null) {
      const reason: DetectionReason =
        tracking && !nearPrevious
          ? 'pitch-change'
          : !tracking && chosen.periodicity >= CONFIRM_PERIODICITY && confirmCount > 0
            ? 'confirming'
            : 'low-periodicity'
      adaptUncertainFloor(periodicity, levelDbfs, stable)
      tracking = false
      hysteresisHz = null
      return result(
        'uncertain',
        null,
        periodicity,
        reason,
        levelDbfs,
        centralDbfs,
        fullDbfs,
        bestInRange.hz,
        bestInRange.lag,
        {
          candidatePeriodicity: bestInRange.periodicity,
          chosenPeriodicity: chosen.periodicity,
          previousHz,
          centsFromPrevious,
          acceptedBy: null,
        },
      )
    }

    tracking = true
    hysteresisHz = chosen.hz
    lastAcceptedHz = chosen.hz
    confirmCount = 0
    confirmHz = null
    if (levelDbfs < noiseFloorDbfs) adaptFloor(levelDbfs, 0)
    return result(
      'tracking',
      chosen.hz,
      chosen.periodicity,
      null,
      levelDbfs,
      centralDbfs,
      fullDbfs,
      chosen.hz,
      chosen.lag,
      {
        candidatePeriodicity: bestInRange.periodicity,
        chosenPeriodicity: chosen.periodicity,
        previousHz,
        centsFromPrevious,
        acceptedBy,
      },
    )
  }

  return { estimate, reset }
}
