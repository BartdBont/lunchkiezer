import { Command, UiSchema } from "@effect/ui"
import { Effect, Schema } from "effect"
import { Action, History, Team } from "./schema.ts"
import { makeTeamSession, OFFLINE } from "./team-session.ts"

export const RequestMessages = {
  ReceivedRound: { team: Team, revision: Schema.Number, changed: Schema.Boolean },
  FailedRequest: {
    error: Schema.String, retryable: Schema.Boolean, revision: Schema.Number, changed: Schema.Boolean
  },
  ReceivedHistory: { history: History, revision: Schema.Number },
  FailedHistory: { error: Schema.String, revision: Schema.Number }
}

const Message = UiSchema.TaggedEnum(RequestMessages)
const decodeTeam = Schema.decodeUnknownSync(Team)
const decodeHistory = Schema.decodeUnknownSync(History)
export const API_ORIGIN = import.meta.env.VITE_API_ORIGIN ?? ""

export function createKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("")
}

type Session = ReturnType<typeof makeTeamSession>

export function makeSession(teamKey: string): Session {
  return makeTeamSession(teamKey, {
    fetch: (input, init) => fetch(input, init),
    storage: () => localStorage,
    createKey,
    apiOrigin: API_ORIGIN
  })
}

export function makeRequestRound(session: Session) {
  return Command.make(
    "RequestRound",
    { args: { revision: Schema.Number, action: Schema.optional(Action) }, mode: "concurrent" },
    ({ revision, action }) => {
      const changed = action !== undefined
      return Effect.tryPromise({
        try: async signal => {
          const outcome = await session.request("/api/round", signal,
            action ? { method: "POST", body: JSON.stringify(action) } : {})
          return "error" in outcome
            ? Message.FailedRequest({ ...outcome, revision, changed })
            : Message.ReceivedRound({ team: decodeTeam(outcome.data), revision, changed })
        },
        catch: () => Message.FailedRequest({ error: OFFLINE, retryable: true, revision, changed })
      }).pipe(Effect.catch(error => Effect.succeed(error)))
    }
  )
}

export function makeRequestHistory(session: Session) {
  return Command.make(
    "RequestHistory",
    { args: { revision: Schema.Number, before: Schema.NullOr(Schema.String) }, mode: "concurrent" },
    ({ revision, before }) =>
      Effect.tryPromise({
        try: async signal => {
          const query = before ? `?before=${encodeURIComponent(before)}` : ""
          const outcome = await session.request(`/api/history${query}`, signal)
          return "error" in outcome
            ? Message.FailedHistory({ error: outcome.error, revision })
            : Message.ReceivedHistory({ history: decodeHistory(outcome.data), revision })
        },
        catch: () => Message.FailedHistory({ error: OFFLINE, revision })
      }).pipe(Effect.catch(error => Effect.succeed(error)))
  )
}
