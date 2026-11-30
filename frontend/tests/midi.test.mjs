import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ApiError, filenameFromDisposition } from '../src/services/api/client.ts'
import { requestMidiExport } from '../src/services/api/midi.ts'
import {
  canExportMidi,
  midiExportLabel,
  saveMidiBlob,
} from '../src/features/lab/midiExportSupport.ts'

const note = {
  startSeconds: 0,
  endSeconds: 0.5,
  durationSeconds: 0.5,
  frequencyHz: 261.63,
  midi: 60,
  name: 'C',
  octave: 4,
  cents: 0,
  confidence: 0.8,
  pitchCurveHz: [261.6, 261.7],
}

function withFetch(fake, run) {
  const original = globalThis.fetch
  globalThis.fetch = fake
  return Promise.resolve(run()).finally(() => {
    globalThis.fetch = original
  })
}

test('habilita a exportação apenas quando há notas segmentadas', () => {
  assert.equal(canExportMidi([note]), true)
  assert.equal(canExportMidi([]), false)
  assert.equal(canExportMidi(null), false)
  assert.equal(canExportMidi(undefined), false)
})

test('descreve o estado de carregamento do botão', () => {
  assert.equal(midiExportLabel(false), 'Exportar MIDI')
  assert.equal(midiExportLabel(true), 'Exportando MIDI…')
})

test('lê o nome sugerido em Content-Disposition', () => {
  assert.equal(filenameFromDisposition('attachment; filename="voz.mid"'), 'voz.mid')
  assert.equal(filenameFromDisposition('attachment; filename=plain.mid'), 'plain.mid')
  assert.equal(
    filenameFromDisposition("attachment; filename*=UTF-8''A%C3%A7%C3%A3o.mid"),
    'Ação.mid',
  )
  assert.equal(filenameFromDisposition(null), null)
})

test('envia só as notas em snake_case e recebe o arquivo MIDI', async () => {
  let captured = null

  await withFetch(
    async (url, init) => {
      captured = { url: String(url), init }
      return new Response(new Uint8Array([0x4d, 0x54, 0x68, 0x64]), {
        status: 200,
        headers: {
          'Content-Type': 'audio/midi',
          'Content-Disposition': 'attachment; filename="voz.mid"',
        },
      })
    },
    async () => {
      const download = await requestMidiExport([note], 'voz.mp3')

      assert.equal(download.filename, 'voz.mid')
      assert.equal(download.blob.type, 'audio/midi')
      assert.equal(captured.url.endsWith('/analysis/midi'), true)
      assert.equal(captured.init.method, 'POST')
      assert.equal(new Headers(captured.init.headers).get('Accept'), 'audio/midi')

      const body = JSON.parse(captured.init.body)
      assert.equal(body.filename, 'voz.mp3')
      assert.deepEqual(body.notes, [
        {
          start_seconds: 0,
          end_seconds: 0.5,
          frequency_hz: 261.63,
          midi: 60,
          name: 'C',
          octave: 4,
          cents: 0,
          confidence: 0.8,
          pitch_curve_hz: [261.6, 261.7],
        },
      ])
      assert.equal('durationSeconds' in body.notes[0], false)
    },
  )
})

test('usa um nome padrão quando o servidor não envia Content-Disposition', async () => {
  await withFetch(
    async () =>
      new Response(new Uint8Array([0x4d, 0x54, 0x68, 0x64]), {
        status: 200,
        headers: { 'Content-Type': 'audio/midi' },
      }),
    async () => {
      const download = await requestMidiExport([note], null)
      assert.equal(download.filename, 'vocal-analyzer.mid')
    },
  )
})

test('propaga erros da API com código e mensagem', async () => {
  await withFetch(
    async () =>
      new Response(
        JSON.stringify({
          error: { code: 'invalid_midi_export', message: 'Notas inválidas para exportação.' },
        }),
        { status: 422, headers: { 'Content-Type': 'application/json' } },
      ),
    async () => {
      await assert.rejects(
        () => requestMidiExport([note], null),
        (error) => {
          assert.ok(error instanceof ApiError)
          assert.equal(error.code, 'invalid_midi_export')
          assert.equal(error.message, 'Notas inválidas para exportação.')
          return true
        },
      )
    },
  )
})

test('dispara o download e revoga a URL temporária', () => {
  const originalCreate = URL.createObjectURL
  const originalRevoke = URL.revokeObjectURL
  const hadDocument = 'document' in globalThis
  const originalDocument = globalThis.document
  const clicked = []
  const appended = []
  const removed = []
  const revoked = []
  const link = {
    href: '',
    download: '',
    rel: '',
    click() {
      clicked.push({ href: this.href, download: this.download })
    },
    remove() {
      removed.push(this.download)
    },
  }

  URL.createObjectURL = () => 'blob:midi'
  URL.revokeObjectURL = (url) => revoked.push(url)
  globalThis.document = {
    body: { append: (node) => appended.push(node) },
    createElement: () => link,
  }

  try {
    saveMidiBlob(new Blob([new Uint8Array([1])], { type: 'audio/midi' }), 'voz.mid')

    assert.deepEqual(clicked, [{ href: 'blob:midi', download: 'voz.mid' }])
    assert.equal(appended.length, 1)
    assert.deepEqual(removed, ['voz.mid'])
    assert.deepEqual(revoked, ['blob:midi'])
  } finally {
    if (originalCreate) URL.createObjectURL = originalCreate
    else delete URL.createObjectURL
    if (originalRevoke) URL.revokeObjectURL = originalRevoke
    else delete URL.revokeObjectURL
    if (hadDocument) globalThis.document = originalDocument
    else delete globalThis.document
  }
})
