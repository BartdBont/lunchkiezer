export type Operation = { readonly name: string; readonly operationId: string }

// A retry with the same name reuses the operation ID, so a lost response never creates a second team.
export function nextOperation(pending: Operation | null, name: string, freshId: string): Operation {
  return pending?.name === name ? pending : { name, operationId: freshId }
}
