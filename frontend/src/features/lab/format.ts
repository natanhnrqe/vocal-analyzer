const decimal = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})
const signed = new Intl.NumberFormat('pt-BR', {
  maximumFractionDigits: 1,
  signDisplay: 'exceptZero',
})

export function formatNumber(value: number): string {
  return decimal.format(value)
}

export function formatCents(value: number | null): string {
  return value === null ? '—' : signed.format(value) + ' cents'
}
