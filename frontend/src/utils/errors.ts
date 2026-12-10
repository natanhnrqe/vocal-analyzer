/** Converte uma falha desconhecida em mensagem exibível. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Não foi possível concluir a operação.'
}
