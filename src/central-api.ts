import { Command, UiSchema } from "@effect/ui"
import { Effect, Redacted, Schema } from "effect"
import { API_ORIGIN } from "./round-api.ts"

const Secret = Schema.Redacted(Schema.String)
export const CentralTeam = Schema.Struct({
  teamId: Schema.String,
  teamName: Schema.String,
  teamToken: Schema.NullOr(Secret),
  adminToken: Schema.NullOr(Secret)
})
const decodeTeams = Schema.decodeUnknownSync(Schema.Struct({
  teams: Schema.Array(Schema.Struct({
    teamId: Schema.String,
    teamName: Schema.String,
    teamToken: Schema.NullOr(Schema.RedactedFromValue(Schema.String)),
    adminToken: Schema.NullOr(Schema.RedactedFromValue(Schema.String))
  }))
}))
const decodeCreated = Schema.decodeUnknownSync(Schema.Struct({ teamId: Schema.String, teamName: Schema.String }))

export const CentralMessages = {
  ReceivedTeams: { teams: Schema.Array(CentralTeam), revision: Schema.Int },
  FailedTeams: { error: Schema.String, retryable: Schema.Boolean, revision: Schema.Int },
  CreatedTeam: { teamId: Schema.String, operationId: Schema.String },
  FailedCreate: { error: Schema.String, retryable: Schema.Boolean, operationId: Schema.String },
  CopiedLink: { label: Schema.String },
  FailedCopy: { label: Schema.String }
}

const Message = UiSchema.TaggedEnum(CentralMessages)
const OFFLINE = "Geen verbinding met teambeheer. Probeer opnieuw."
const NO_ACCESS = "Deze beheerlink geeft geen toegang."
type Failure = { readonly error: string; readonly retryable: boolean }

async function call(
  token: Redacted.Redacted<string>,
  signal: AbortSignal,
  init: { readonly method?: "POST"; readonly body?: string } = {}
): Promise<{ readonly data: unknown } | Failure> {
  const response = await fetch(`${API_ORIGIN}/api/central/teams`, {
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    headers: {
      Authorization: `Bearer ${Redacted.value(token)}`,
      ...(init.body ? { "Content-Type": "application/json" } : {})
    },
    ...init
  })
  if (response.status === 401) return { error: NO_ACCESS, retryable: false }
  if (response.status >= 500) return { error: OFFLINE, retryable: true }
  const data: unknown = await response.json()
  if (!response.ok) {
    const error = data && typeof data === "object" ? (data as Record<string, unknown>).error : undefined
    return { error: typeof error === "string" ? error : OFFLINE, retryable: false }
  }
  return { data }
}

export function makeCentralCommands(token: Redacted.Redacted<string>) {
  const RequestTeams = Command.make(
    "RequestTeams",
    { args: { revision: Schema.Int }, mode: "switch" },
    ({ revision }) => Effect.tryPromise({
      try: async signal => {
        const outcome = await call(token, signal)
        return "error" in outcome
          ? Message.FailedTeams({ ...outcome, revision })
          : Message.ReceivedTeams({ teams: decodeTeams(outcome.data).teams, revision })
      },
      catch: () => Message.FailedTeams({ error: OFFLINE, retryable: true, revision })
    }).pipe(Effect.catch(error => Effect.succeed(error)))
  )

  const CreateTeam = Command.make(
    "CreateTeam",
    { args: { name: Schema.String, operationId: Schema.String }, mode: "queue" },
    ({ name, operationId }) => Effect.tryPromise({
      try: async signal => {
        const outcome = await call(token, signal, { method: "POST", body: JSON.stringify({ name, operationId }) })
        return "error" in outcome
          ? Message.FailedCreate({ ...outcome, operationId })
          : Message.CreatedTeam({ teamId: decodeCreated(outcome.data).teamId, operationId })
      },
      catch: () => Message.FailedCreate({ error: OFFLINE, retryable: true, operationId })
    }).pipe(Effect.catch(error => Effect.succeed(error)))
  )

  const CopyLink = Command.make(
    "CopyLink",
    { args: { link: Schema.Redacted(Schema.String), label: Schema.String }, mode: "switch" },
    ({ link, label }) => Effect.tryPromise({
      try: async () => {
        await navigator.clipboard.writeText(Redacted.value(link))
        return Message.CopiedLink({ label })
      },
      catch: () => Message.FailedCopy({ label })
    }).pipe(Effect.catch(error => Effect.succeed(error)))
  )

  return { RequestTeams, CreateTeam, CopyLink }
}
