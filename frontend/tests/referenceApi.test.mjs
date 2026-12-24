import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  cancelReferenceProcessing,
  compareReferencePerformance,
  createReference,
  deleteReference,
  deleteReferenceNote,
  extractReferenceNotes,
  getReference,
  getReferenceStatus,
  importReferenceMidi,
  listReferences,
  referenceAudioUrl,
  reviewReferenceNotes,
  updateReference,
  updateReferenceNote,
} from '../src/services/api/references.ts'
import { ApiError, apiRequest, isApiAbort } from '../src/services/api/client.ts'

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

test('cria referência com multipart e campos opcionais vazios omitidos', async () => {
  const original = globalThis.fetch
  let captured = null
  globalThis.fetch = async (url, init) => {
    captured = { url, init }
    return jsonResponse({ id: 'track-1' }, 201)
  }

  try {
    const file = new File([new Uint8Array([1, 2, 3])], 'voz.wav', { type: 'audio/wav' })
    const result = await createReference({
      audio: file,
      title: 'Minha música',
      artist: '  ',
      bpm: 120,
      keySignature: 'C',
    })

    assert.equal(result.id, 'track-1')
    assert.match(String(captured.url), /\/references$/)
    assert.equal(captured.init.method, 'POST')
    assert.ok(captured.init.body instanceof FormData)
    assert.equal(captured.init.body.get('title'), 'Minha música')
    assert.equal(captured.init.body.get('bpm'), '120')
    assert.equal(captured.init.body.get('key_signature'), 'C')
    assert.equal(captured.init.body.get('artist'), null)
    assert.equal(captured.init.body.get('time_signature'), null)
    assert.equal(captured.init.body.get('audio').name, 'voz.wav')
  } finally {
    globalThis.fetch = original
  }
})

test('atualiza metadados com JSON e codifica o id', async () => {
  const original = globalThis.fetch
  let captured = null
  globalThis.fetch = async (url, init) => {
    captured = { url, init }
    return jsonResponse({ id: 'a/b' })
  }

  try {
    await updateReference('a/b', { title: 'Novo', artist: null, bpm: null })

    assert.match(String(captured.url), /\/references\/a%2Fb$/)
    assert.equal(captured.init.method, 'PATCH')
    assert.deepEqual(JSON.parse(captured.init.body), {
      title: 'Novo',
      artist: null,
      bpm: null,
    })
    assert.equal(captured.init.headers.get('Content-Type'), 'application/json')
  } finally {
    globalThis.fetch = original
  }
})

test('lista, consulta e exclui referências', async () => {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method ?? 'GET' })
    if ((init.method ?? 'GET') === 'DELETE') {
      return new Response(null, { status: 204 })
    }
    if (String(url).endsWith('/track-1')) {
      return jsonResponse({ id: 'track-1' })
    }
    return jsonResponse({ items: [{ id: 'track-1' }], total: 1 })
  }

  try {
    const listing = await listReferences()
    const detail = await getReference('track-1')
    await deleteReference('track-1')

    assert.equal(listing.total, 1)
    assert.equal(detail.id, 'track-1')
    assert.deepEqual(
      calls.map((call) => call.method),
      ['GET', 'GET', 'DELETE'],
    )
    assert.match(calls[1].url, /\/references\/track-1$/)
  } finally {
    globalThis.fetch = original
  }
})

test('importa MIDI como multipart no endpoint de notas', async () => {
  const original = globalThis.fetch
  let captured = null
  globalThis.fetch = async (url, init) => {
    captured = { url, init }
    return jsonResponse({ id: 'track-1' }, 200)
  }

  try {
    const file = new File([new Uint8Array([77, 84, 104, 100])], 'notas.mid', {
      type: 'audio/midi',
    })
    await importReferenceMidi('track-1', file)

    assert.match(String(captured.url), /\/references\/track-1\/notes\/midi$/)
    assert.equal(captured.init.method, 'POST')
    assert.ok(captured.init.body instanceof FormData)
    assert.equal(captured.init.body.get('midi').name, 'notas.mid')
  } finally {
    globalThis.fetch = original
  }
})

test('extrai, atualiza, remove e revisa notas', async () => {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', body: init.body })
    return jsonResponse({ id: 'track-1' })
  }

  try {
    await extractReferenceNotes('track-1')
    await updateReferenceNote('track-1', 'note-1', {
      midi: 62,
      start_seconds: 0.1,
      end_seconds: 0.4,
    })
    await deleteReferenceNote('track-1', 'note-1')
    await reviewReferenceNotes('track-1')

    assert.deepEqual(
      calls.map((call) => `${call.method} ${call.url}`),
      [
        'POST http://localhost:8000/references/track-1/notes/extract',
        'PATCH http://localhost:8000/references/track-1/notes/note-1',
        'DELETE http://localhost:8000/references/track-1/notes/note-1',
        'POST http://localhost:8000/references/track-1/notes/review',
      ],
    )
    assert.deepEqual(JSON.parse(calls[1].body), {
      midi: 62,
      start_seconds: 0.1,
      end_seconds: 0.4,
    })
  } finally {
    globalThis.fetch = original
  }
})

test('consulta estado/progresso e solicita cancelamento idempotente', async () => {
  const original = globalThis.fetch
  const calls = []
  const canceled = {
    processing_status: 'cancelling',
    data_source: 'audio_extraction',
    updated_at: '2026-12-23T12:00:02Z',
    progress: {
      stage: 'viterbi',
      completed_frames: 512,
      total_frames: 1024,
      started_at: '2026-12-23T12:00:00Z',
      updated_at: '2026-12-23T12:00:02Z',
      cancel_requested: true,
    },
  }
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method ?? 'GET' })
    return jsonResponse(canceled)
  }

  try {
    const snapshot = await getReferenceStatus('track/1')
    const result = await cancelReferenceProcessing('track/1')

    assert.equal(snapshot.progress?.stage, 'viterbi')
    assert.equal(result.progress?.cancel_requested, true)
    assert.deepEqual(calls, [
      { url: 'http://localhost:8000/references/track%2F1/status', method: 'GET' },
      { url: 'http://localhost:8000/references/track%2F1/cancel', method: 'POST' },
    ])
  } finally {
    globalThis.fetch = original
  }
})

test('aborte externo cancela a requisição e não é confundido com timeout', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener(
        'abort',
        () => reject(new DOMException('aborted', 'AbortError')),
        { once: true },
      )
    })

  try {
    const controller = new AbortController()
    const pending = getReference('track-1', { signal: controller.signal })
    controller.abort()
    await assert.rejects(pending, (error) => {
      assert.ok(error instanceof ApiError)
      assert.equal(error.code, 'aborted')
      assert.equal(isApiAbort(error), true)
      return true
    })
  } finally {
    globalThis.fetch = original
  }
})

test('traduz erro HTTP da API preservando status e code', async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () =>
    jsonResponse(
      { error: { code: 'reference_extraction_busy', message: 'Análise em andamento.' } },
      409,
    )

  try {
    await assert.rejects(getReference('track-1'), (error) => {
      assert.ok(error instanceof ApiError)
      assert.equal(error.status, 409)
      assert.equal(error.code, 'reference_extraction_busy')
      assert.equal(error.message, 'Análise em andamento.')
      assert.equal(isApiAbort(error), false)
      return true
    })
  } finally {
    globalThis.fetch = original
  }
})

test('timeout real da requisição não é confundido com cancelamento externo', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener(
        'abort',
        () => reject(new DOMException('aborted', 'AbortError')),
        { once: true },
      )
    })

  try {
    await assert.rejects(apiRequest('/references', {}, 5), (error) => {
      assert.ok(error instanceof ApiError)
      assert.equal(error.status, 0)
      assert.equal(error.code, 'timeout')
      assert.equal(isApiAbort(error), false)
      return true
    })
  } finally {
    globalThis.fetch = original
  }
})

test('monta a URL do áudio da referência com o id codificado', () => {
  assert.equal(referenceAudioUrl('a/b'), 'http://localhost:8000/references/a%2Fb/audio')
})

test('envia a execução como multipart e parâmetros de comparação', async () => {
  const original = globalThis.fetch
  let captured = null
  globalThis.fetch = async (url, init) => {
    captured = { url, init }
    return jsonResponse({ summary: { overall_score: 90 } })
  }

  try {
    const audio = new Blob([new Uint8Array([82, 73, 70, 70])], { type: 'audio/wav' })
    const result = await compareReferencePerformance('track-1', audio, {
      voice: 2,
      startSeconds: 1.5,
    })

    assert.equal(result.summary.overall_score, 90)
    assert.match(
      String(captured.url),
      /\/references\/track-1\/compare\?voice=2&start_seconds=1\.5$/,
    )
    assert.equal(captured.init.method, 'POST')
    assert.ok(captured.init.body instanceof FormData)
    assert.equal(captured.init.body.get('audio').name, 'execucao.wav')
  } finally {
    globalThis.fetch = original
  }
})
