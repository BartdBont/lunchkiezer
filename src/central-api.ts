import { Command, UiSchema } from "@effect/ui"
import { Effect, Redacted, Schema } from "effect"
import { API_ORIGIN, makeSession } from "./round-api.ts"
import { History, Team } from "./schema.ts"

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
const decodeRound = Schema.decodeUnknownSync(Team)
const decodeHistory = Schema.decodeUnknownSync(History)

export const CentralMessages = {
  ReceivedTeams: { teams: Schema.Array(CentralTeam), revision: Schema.Int },
  FailedTeams: { error: Schema.String, retryable: Schema.Boolean, revision: Schema.Int },
  CreatedTeam: { teamId: Schema.String, operationId: Schema.String },
  FailedCreate: { error: Schema.String, retryable: Schema.Boolean, operationId: Schema.String },
  ReceivedDetailRound: { teamId: Schema.String, generation: Schema.Int, team: Team },
  FailedDetailRound: { teamId: Schema.String, generation: Schema.Int, error: Schema.String },
  ReceivedDetailHistory: { teamId: Schema.String, generation: Schema.Int, before: Schema.NullOr(Schema.String), history: History },
  FailedDetailHistory: { teamId: Schema.String, generation: Schema.Int, error: Schema.String },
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
  const RequestDetailRound = Command.make("RequestDetailRound", {
    args: { teamId: Schema.String, generation: Schema.Int, credential: Secret }, mode: "concurrent"
  }, ({ teamId, generation, credential }) => Effect.tryPromise({
    try: async signal => {
      const outcome = await makeSession(Redacted.value(credential)).request("/api/round", signal)
      if ("error" in outcome) return Message.FailedDetailRound({ teamId, generation, error: outcome.error })
      if (!outcome.data || typeof outcome.data !== "object" || !("teamId" in outcome.data) || outcome.data.teamId !== teamId)
        return Message.FailedDetailRound({ teamId, generation, error: OFFLINE })
      return Message.ReceivedDetailRound({ teamId, generation, team: decodeRound(outcome.data) })
    },
    catch: () => Message.FailedDetailRound({ teamId, generation, error: OFFLINE })
  }).pipe(Effect.catch(error => Effect.succeed(error))))

  const RequestDetailHistory = Command.make("RequestDetailHistory", {
    args: { teamId: Schema.String, generation: Schema.Int, before: Schema.NullOr(Schema.String), credential: Secret }, mode: "concurrent"
  }, ({ teamId, generation, before, credential }) => Effect.tryPromise({
    try: async signal => {
      const session = makeSession(Redacted.value(credential))
      const outcome = await session.history(teamId, before, signal)
      return "error" in outcome
        ? Message.FailedDetailHistory({ teamId, generation, error: outcome.error })
        : Message.ReceivedDetailHistory({ teamId, generation, before, history: decodeHistory(outcome.data) })
    },
    catch: () => Message.FailedDetailHistory({ teamId, generation, error: OFFLINE })
  }).pipe(Effect.catch(error => Effect.succeed(error))))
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

  return { RequestTeams, CreateTeam, CopyLink, RequestDetailRound, RequestDetailHistory }
}
