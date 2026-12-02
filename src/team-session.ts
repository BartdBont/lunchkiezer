export type Failure = { readonly error: string; readonly retryable: boolean }
export type TeamContext = { readonly teamId: string; readonly teamName: string; readonly isAdmin: boolean }
type KeyStorage = Pick<Storage, "getItem" | "setItem">
type Deps = {
  readonly fetch: typeof fetch
  readonly storage: () => KeyStorage
  readonly createKey: () => string
  readonly apiOrigin: string
}

const KEY_PATTERN = /^[a-f0-9]{64}$/

export const OFFLINE = "Geen verbinding met de lunchronde. Probeer opnieuw."
export const NO_LINK = "Open de teamlink om mee te doen."
export const NO_ACCESS = "Deze link geeft geen toegang. Vraag een nieuwe link aan bij je team."
export const NO_STORAGE = "Sta lokale opslag toe in je browser en open de link opnieuw."
const CHANGED = "De teamgegevens zijn gewijzigd. Probeer opnieuw."

export function browserKey(
  storage: KeyStorage,
  createKey: () => string,
  teamId: string,
  role: "participant" | "starter"
) {
  const storageKey = `lunchkiezer:${teamId}:${role}`
  const existingKey = storage.getItem(storageKey)
  if (existingKey && KEY_PATTERN.test(existingKey)) return existingKey

  const key = createKey()
  storage.setItem(storageKey, key)
  return key
}

function isContext(value: unknown): value is TeamContext {
  if (!value || typeof value !== "object") return false
  const { teamId, teamName, isAdmin } = value as Record<string, unknown>
  return typeof teamId === "string" && teamId.length > 0 && typeof teamName === "string" && typeof isAdmin === "boolean"
}

function serverError(data: unknown) {
  const error = data && typeof data === "object" ? (data as Record<string, unknown>).error : undefined
  return typeof error === "string" ? error : OFFLINE
}

export function makeTeamSession(teamKey: string, deps: Deps) {
  let current: Promise<TeamContext | Failure> | null = null

  async function load(): Promise<TeamContext | Failure> {
    try {
      const response = await deps.fetch(`${deps.apiOrigin}/api/team`, {
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${teamKey}` }
      })
      if (response.status === 401) return { error: NO_ACCESS, retryable: false }
      if (response.status >= 500) return { error: OFFLINE, retryable: true }
      const data: unknown = await response.json()
      if (!response.ok) return { error: serverError(data), retryable: false }
      return isContext(data) ? { teamId: data.teamId, teamName: data.teamName, isAdmin: data.isAdmin } : { error: OFFLINE, retryable: true }
    } catch {
      return { error: OFFLINE, retryable: true }
    }
  }

  function context() {
    if (current) return current
    const lookup = load().then(outcome => {
      if ("error" in outcome && current === lookup) current = null
      return outcome
    })
    current = lookup
    return lookup
  }

  function forget(lookup: Promise<TeamContext | Failure>) {
    if (current === lookup) current = null
  }

  async function history(teamId: string, before: string | null, signal: AbortSignal): Promise<{ readonly data: unknown } | Failure> {
    if (!teamKey) return { error: NO_LINK, retryable: false }
    const lookup = context()
    const team = await lookup
    if ("error" in team) return team
    if (team.teamId !== teamId) return { error: CHANGED, retryable: true }
    const query = before ? `?before=${encodeURIComponent(before)}` : ""
    const response = await deps.fetch(`${deps.apiOrigin}/api/history${query}`, {
      cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      headers: { Authorization: `Bearer ${teamKey}` }
    })
    if (response.status === 401) {
      forget(lookup)
      return { error: NO_ACCESS, retryable: false }
    }
    if (response.status >= 500) return { error: OFFLINE, retryable: true }
    const data: unknown = await response.json()
    return response.ok ? { data } : { error: serverError(data), retryable: false }
  }

  async function request(
    path: string,
    signal: AbortSignal,
    init: { readonly method?: "POST"; readonly body?: string } = {}
  ): Promise<{ readonly data: unknown } | Failure> {
    if (!teamKey) return { error: NO_LINK, retryable: false }
    const lookup = context()
    const team = await lookup
    if ("error" in team) return team

    let participantKey: string
    let starterKey: string
    try {
      const storage = deps.storage()
      participantKey = browserKey(storage, deps.createKey, team.teamId, "participant")
      starterKey = browserKey(storage, deps.createKey, team.teamId, "starter")
    } catch {
      return { error: NO_STORAGE, retryable: false }
    }

    const response = await deps.fetch(`${deps.apiOrigin}${path}`, {
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      headers: {
        Authorization: `Bearer ${teamKey}`,
        "X-Participant-Key": participantKey,
        "X-Starter-Key": starterKey,
        ...(init.body ? { "Content-Type": "application/json" } : {})
      },
      ...init
    })
    if (response.status === 401) {
      forget(lookup)
      return { error: NO_ACCESS, retryable: false }
    }
    if (response.status >= 500) return { error: OFFLINE, retryable: true }
    const data: unknown = await response.json()
    if (!response.ok) return { error: serverError(data), retryable: false }
    if (data && typeof data === "object" && "teamId" in data && data.teamId !== team.teamId) {
      forget(lookup)
      return { error: CHANGED, retryable: true }
    }
    return { data }
  }

  return { context, request, history }
}
