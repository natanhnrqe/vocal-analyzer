import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildPitchSegments } from '../src/features/library/pianoRollModel.ts'
import {
  createReferenceTake,
  deleteReferenceTake,
  getReferenceTake,
  listReferenceTakes,
} from '../src/services/api/references.ts'
import { createSongSession } from '../src/features/studio/songSession.ts'
import { sample } from '../src/features/studio/songTake.ts'
import {
  addTakeSummary,
  comparisonPair,
  formatTakeSummary,
  removeTakeSummary,
  toggleTakeComparison,
} from '../src/features/studio/takeFormat.ts'
import {
  analyzeComparison,
  buildComparisonTakes,
  comparisonGaps,
  comparisonRegion,
} from '../src/features/studio/takeComparisonModel.ts'
import {
  livePassesToTake,
  takePassesToLive,
  takeSummaryOf,
} from '../src/features/studio/takeTransfer.ts'

const TRACKING = (time, hz, raw = hz, confidence = 0.9) => ({
  type: 'observation',
  state: 'tracking',
  rawHz: raw,
  frame: { timeSeconds: time, frequencyHz: hz, voiced: true, confidence },
})

const QUIET = (time, confidence = 0.2) => ({
  type: 'observation',
  state: 'quiet',
  rawHz: null,
  frame: { timeSeconds: time, frequencyHz: null, voiced: false, confidence },
})

function detail(id, name, passes) {
  return {
    id,
    reference_id: 'track-1',
    name,
    created_at: '2026-12-14T10:00:00+00:00',
    duration_seconds: 2,
    pass_count: passes.length,
    sample_count: 0,
    voiced_sample_count: 0,
    gap_count: 0,
    schema_version: 1,
    practice_start_seconds: null,
    practice_end_seconds: null,
    passes,
  }
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

test('converte eventos ao vivo para o contrato persistido sem decimar nada', () => {
  const live = [
    TRACKING(0.1, 441.5, 440),
    QUIET(0.2),
    { type: 'gap', startSeconds: 0.3, endSeconds: 0.5 },
    TRACKING(0.6, 493.1, 493.883, 0.8),
  ]

  assert.deepEqual(livePassesToTake([live]), [
    {
      events: [
        {
          type: 'observation',
          time_seconds: 0.1,
          raw_hz: 440,
          smoothed_hz: 441.5,
          confidence: 0.9,
          voiced: true,
          state: 'tracking',
        },
        {
          type: 'observation',
          time_seconds: 0.2,
          raw_hz: null,
          smoothed_hz: null,
          confidence: 0.2,
          voiced: false,
          state: 'quiet',
        },
        { type: 'gap', start_seconds: 0.3, end_seconds: 0.5 },
        {
          type: 'observation',
          time_seconds: 0.6,
          raw_hz: 493.883,
          smoothed_hz: 493.1,
          confidence: 0.8,
          voiced: true,
          state: 'tracking',
        },
      ],
    },
  ])
})

test('reconstrói a captura salva com timestamps, confiança e lacunas intactos', () => {
  const payload = livePassesToTake([
    [
      TRACKING(0.1, 441.5, 440, 0.91),
      QUIET(0.2),
      { type: 'gap', startSeconds: 0.3, endSeconds: 0.5 },
    ],
    [TRACKING(1.25, 493.1, 493.883, 0.82)],
  ])
  const rebuilt = takePassesToLive({ passes: payload })

  assert.equal(rebuilt.length, 2)
  assert.equal(rebuilt[0][0].frame.frequencyHz, 441.5)
  assert.equal(rebuilt[0][0].rawHz, 440)
  assert.equal(rebuilt[0][0].frame.confidence, 0.91)
  assert.equal(rebuilt[0][1].state, 'quiet')
  assert.deepEqual(rebuilt[0][2], { type: 'gap', startSeconds: 0.3, endSeconds: 0.5 })
  assert.equal(rebuilt[1][0].frame.timeSeconds, 1.25)

  const segments = buildPitchSegments(rebuilt[0].map(sample))
  assert.equal(segments.length, 1, 'a lacuna jamais liga os dois lados')
  assert.deepEqual(
    segments[0].map((point) => point.frequencyHz),
    [440],
  )
})

test('lacuna entre duas amostras gera dois trechos separados no piano roll', () => {
  const payload = livePassesToTake([
    [TRACKING(0.1, 440), { type: 'gap', startSeconds: 0.2, endSeconds: 0.3 }, TRACKING(0.4, 442)],
  ])
  const rebuilt = takePassesToLive({ passes: payload })
  const segments = buildPitchSegments(rebuilt[0].map(sample))
  assert.equal(segments.length, 2)
  assert.deepEqual(
    segments.map((points) => points.map((point) => point.frequencyHz)),
    [[440], [442]],
  )
})

test('resume a execução sem carregar amostras e sem corrigir oitava', () => {
  const summary = takeSummaryOf(
    detail('take-1', 'Tentativa', [{ events: livePassesToTake([[TRACKING(0.1, 220)]])[0].events }]),
  )
  assert.deepEqual(summary, {
    id: 'take-1',
    reference_id: 'track-1',
    name: 'Tentativa',
    created_at: '2026-12-14T10:00:00+00:00',
    duration_seconds: 2,
    pass_count: 1,
    sample_count: 0,
    voiced_sample_count: 0,
    gap_count: 0,
    schema_version: 1,
    practice_start_seconds: null,
    practice_end_seconds: null,
  })
})

test('formata resumo, adiciona, remove e limita a comparação a duas execuções', () => {
  const summary = {
    id: 'take-1',
    reference_id: 'track-1',
    name: 'Tentativa',
    created_at: '2026-12-14T10:00:00+00:00',
    duration_seconds: 65,
    pass_count: 2,
    sample_count: 7,
    voiced_sample_count: 5,
    gap_count: 1,
    schema_version: 1,
    practice_start_seconds: null,
    practice_end_seconds: null,
  }
  assert.equal(
    formatTakeSummary(summary),
    '1:05 · 2 passagens · 5 de 7 amostras com pitch · 1 lacuna',
  )

  const newer = { ...summary, id: 'take-2', name: 'Nova' }
  assert.deepEqual(
    addTakeSummary([summary], { ...newer, passes: [] }).map((item) => item.id),
    ['take-2', 'take-1'],
  )
  assert.deepEqual(addTakeSummary([summary], { ...summary, passes: [] }), [summary])
  assert.deepEqual(removeTakeSummary([summary, newer], 'take-1'), [newer])

  assert.deepEqual(toggleTakeComparison([], 'a'), ['a'])
  assert.deepEqual(toggleTakeComparison(['a'], 'a'), [])
  assert.deepEqual(toggleTakeComparison(['a', 'b'], 'c'), ['b', 'c'])
  assert.deepEqual(comparisonPair(['a', 'b']), ['a', 'b'])
  assert.equal(comparisonPair(['a']), null)
})

test('chama a API de execuções com caminhos, corpo e exclusão corretos', async () => {
  const original = globalThis.fetch
  const calls = []
  const saved = detail('take-1', 'Primeira', [{ events: [] }])
  globalThis.fetch = async (url, init = {}) => {
    calls.push({
      url: String(url),
      method: init.method ?? 'GET',
      body: init.body,
      contentType: new Headers(init.headers).get('Content-Type'),
    })
    if ((init.method ?? 'GET') === 'DELETE') return new Response(null, { status: 204 })
    if ((init.method ?? 'GET') === 'POST') return jsonResponse(saved, 201)
    if (String(url).endsWith('/take-1')) return jsonResponse(saved)
    return jsonResponse({ items: [saved], total: 1 })
  }

  try {
    const listing = await listReferenceTakes('a/b')
    const opened = await getReferenceTake('a/b', 'take-1')
    const created = await createReferenceTake('a/b', {
      name: null,
      client_token: 'token-1',
      passes: [{ events: [] }],
    })
    await deleteReferenceTake('a/b', 'take-1')

    assert.equal(listing.total, 1)
    assert.equal(opened.id, 'take-1')
    assert.equal(created.id, 'take-1')
    assert.deepEqual(
      calls.map((call) => call.method),
      ['GET', 'GET', 'POST', 'DELETE'],
    )
    assert.match(calls[0].url, /\/references\/a%2Fb\/takes$/)
    assert.match(calls[1].url, /\/references\/a%2Fb\/takes\/take-1$/)
    assert.match(calls[3].url, /\/references\/a%2Fb\/takes\/take-1$/)
    assert.equal(calls[2].contentType, 'application/json')
    assert.deepEqual(JSON.parse(calls[2].body), {
      name: null,
      client_token: 'token-1',
      passes: [{ events: [] }],
    })
  } finally {
    globalThis.fetch = original
  }
})

test('compara duas execuções na mesma janela temporal sem correção de oitava', () => {
  const first = detail('take-a', 'A', [
    {
      events: livePassesToTake([[TRACKING(0.1, 440), TRACKING(0.6, 442), TRACKING(1.0, 439)]])[0]
        .events,
    },
  ])
  const second = detail('take-b', 'B', [
    {
      events: livePassesToTake([[TRACKING(0.1, 220), TRACKING(0.6, 221), TRACKING(1.0, 219)]])[0]
        .events,
    },
  ])

  const takes = buildComparisonTakes([first, second])
  assert.deepEqual(
    takes.map((take) => take.name),
    ['A', 'B'],
  )
  assert.notEqual(takes[0].color, takes[1].color)

  const region = comparisonRegion(takes)
  assert.deepEqual(region, { startSeconds: 0.1, endSeconds: 1.25 })

  const analyses = analyzeComparison(takes, region.startSeconds, region.endSeconds)
  for (const entry of analyses) {
    assert.equal(entry.analysis.startSeconds, 0.1)
    assert.equal(entry.analysis.endSeconds, 1.25)
    assert.equal(entry.analysis.enoughData, true)
  }
  assert.ok(Math.abs(analyses[0].analysis.medianHz - 440) < 0.01)
  assert.ok(Math.abs(analyses[1].analysis.medianHz - 220) < 0.01)
  assert.equal(analyses[0].analysis.octave, 4)
  assert.equal(analyses[1].analysis.octave, 3)
})

test('lacunas da comparação são recortadas à janela e nunca unem trajetórias', () => {
  const take = buildComparisonTakes([
    detail('take-a', 'A', [
      {
        events: livePassesToTake([
          [
            TRACKING(0.1, 440),
            { type: 'gap', startSeconds: 0.2, endSeconds: 0.5 },
            TRACKING(0.6, 442),
          ],
        ])[0].events,
      },
    ]),
    detail('take-b', 'B', [
      { events: livePassesToTake([[TRACKING(0.1, 220), TRACKING(0.6, 221)]])[0].events },
    ]),
  ])[0]

  assert.deepEqual(comparisonGaps(take, 0.3, 0.7), [{ startSeconds: 0.3, endSeconds: 0.5 }])
})

test('abrir uma execução salva entra em revisão sem ativar o microfone', () => {
  const session = createSongSession({
    audioUrl: '/reference.wav',
    trackDuration: 90,
    initialPosition: 0,
    openCapture() {
      throw new Error('o microfone não deveria abrir ao carregar o histórico')
    },
  })
  const before = session.getSnapshot().takeId
  const payload = livePassesToTake([[TRACKING(0.1, 441.5, 440)], [TRACKING(1.2, 493.1, 493.883)]])
  session.loadTake(takePassesToLive({ passes: payload }))

  const state = session.getSnapshot()
  assert.equal(state.phase, 'paused')
  assert.equal(state.microphone, 'off')
  assert.equal(state.reviewing, true)
  assert.equal(state.takeId, before, 'a seleção temporal permanece válida')
  assert.equal(state.takeVersion, session.take.version())
  assert.equal(session.take.at(1.2, 0.035)?.pitch.frequencyHz, 493.883)
  assert.deepEqual(
    session.take.passRanges().map((range) => range.pass),
    [0, 1],
  )

  session.startNewTake()
  assert.equal(session.getSnapshot().reviewing, false)
  assert.equal(session.take.isEmpty(), true)
  assert.equal(session.getSnapshot().takeId, before + 1)
})

test('comparação não tem região comum quando as passagens não se sobrepõem', () => {
  const takes = buildComparisonTakes([
    detail('take-a', 'A', [
      { events: livePassesToTake([[TRACKING(0.1, 440), TRACKING(0.2, 441)]])[0].events },
    ]),
    detail('take-b', 'B', [
      { events: livePassesToTake([[TRACKING(1.0, 220), TRACKING(1.1, 221)]])[0].events },
    ]),
  ])
  assert.equal(comparisonRegion(takes), null)
  assert.deepEqual(comparisonGaps(takes[0], 0.5, 0.6), [])
})
