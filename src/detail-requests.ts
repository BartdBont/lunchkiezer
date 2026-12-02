export function isCurrentDetail(
  selected: string | null, currentGeneration: number, view: string,
  teamId: string, generation: number, expectedView: string
) {
  return selected === teamId && currentGeneration === generation && view === expectedView
}
