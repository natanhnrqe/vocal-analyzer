import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  formatBpm,
  formatChannels,
  formatDateTime,
  formatDuration,
  formatFileSize,
  noteSequenceSummary,
  parseBpmInput,
  sourceLabel,
  statusLabel,
  statusTone,
  titleFromFilename,
  validateTitle,
  validationLabel,
} from '../src/features/library/referenceFormat.ts'

test('formata duração em minutos e segundos', () => {
  assert.equal(formatDuration(null), '—')
  assert.equal(formatDuration(0), '—')
  assert.equal(formatDuration(59), '0:59')
  assert.equal(formatDuration(60), '1:00')
  assert.equal(formatDuration(125), '2:05')
})

test('formata tamanho de arquivo', () => {
  assert.equal(formatFileSize(0), '—')
  assert.equal(formatFileSize(500), '500 B')
  assert.equal(formatFileSize(1536), '1.5 KB')
  assert.equal(formatFileSize(2 * 1024 * 1024), '2.0 MB')
})

test('formata BPM e canais', () => {
  assert.equal(formatBpm(null), '—')
  assert.equal(formatBpm(120), '120 BPM')
  assert.equal(formatChannels(1), 'Mono')
  assert.equal(formatChannels(2), 'Estéreo')
})

test('rótulos de estado, origem e validação são estáveis', () => {
  assert.equal(statusLabel('pending'), 'Pendente')
  assert.equal(statusLabel('processing'), 'Processando')
  assert.equal(statusLabel('cancelling'), 'Cancelando')
  assert.equal(statusLabel('cancelled'), 'Cancelada')
  assert.equal(statusLabel('completed'), 'Concluída')
  assert.equal(statusLabel('failed'), 'Falhou')
  assert.equal(statusLabel('needs_review'), 'Revisão necessária')
  assert.equal(statusTone('completed'), 'positive')
  assert.equal(statusTone('failed'), 'negative')
  assert.equal(statusTone('pending'), 'neutral')
  assert.equal(sourceLabel('manual'), 'Manual')
  assert.equal(sourceLabel('midi_import'), 'MIDI importado')
  assert.equal(sourceLabel('audio_extraction'), 'Extração de áudio')
  assert.equal(sourceLabel('external'), 'Fonte externa')
  assert.equal(validationLabel('unvalidated'), 'Não validada')
  assert.equal(validationLabel('needs_review'), 'Revisão necessária')
  assert.equal(validationLabel('reviewed'), 'Revisada')
})

test('resume a sequência de notas', () => {
  assert.equal(noteSequenceSummary(null), 'Ainda não definida')
  assert.equal(noteSequenceSummary({ notes: [] }), 'Vazia')
  assert.equal(noteSequenceSummary({ notes: [{}] }), '1 nota')
  assert.equal(noteSequenceSummary({ notes: [{}, {}] }), '2 notas')
})

test('valida título', () => {
  assert.equal(validateTitle('  '), 'Informe um título.')
  assert.equal(validateTitle('x'.repeat(201)), 'O título deve ter até 200 caracteres.')
  assert.equal(validateTitle('Minha música'), null)
})

test('interpreta BPM opcional com vírgula ou ponto', () => {
  assert.deepEqual(parseBpmInput(''), { value: null, error: null })
  assert.deepEqual(parseBpmInput('120'), { value: 120, error: null })
  assert.deepEqual(parseBpmInput('120,5'), { value: 120.5, error: null })
  assert.equal(parseBpmInput('0').error, 'O BPM deve estar entre 1 e 400.')
  assert.equal(parseBpmInput('401').error, 'O BPM deve estar entre 1 e 400.')
  assert.equal(parseBpmInput('abc').error, 'Informe um BPM numérico.')
})

test('deriva título do nome do arquivo sem caminho nem extensão', () => {
  assert.equal(titleFromFilename('C:\\pasta\\Minha_Musica.mp3'), 'Minha Musica')
  assert.equal(titleFromFilename('/tmp/Ensaio final.WAV'), 'Ensaio final')
  assert.equal(titleFromFilename('sem_extensao'), 'sem extensao')
})

test('data inválida é exibida como veio', () => {
  assert.equal(formatDateTime('não é data'), 'não é data')
})
