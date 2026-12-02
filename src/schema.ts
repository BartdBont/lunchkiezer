import { Schema } from "effect"

const Place = Schema.Struct({ id: Schema.String, name: Schema.String })
const Total = Place.mapFields(fields => ({ ...fields, votes: Schema.Int }))
const VotingPhase = Schema.Literals(["open", "decision"])
const RoundPhase = Schema.Literals(["open", "decision", "result"])

const Result = Schema.Struct({
  winnerId: Schema.String,
  decidedByStarter: Schema.Boolean,
  decidedInRunoff: Schema.Boolean,
  totals: Schema.Array(Total)
})

export const Round = Schema.Struct({
  id: Schema.String,
  phase: RoundPhase,
  places: Schema.Array(Place),
  ownName: Schema.NullOr(Schema.String),
  ownVote: Schema.NullOr(Schema.String),
  isStarter: Schema.Boolean,
  canClose: Schema.Boolean,
  votesReceived: Schema.NullOr(Schema.Int),
  participantCount: Schema.optional(Schema.NullOr(Schema.Int)),
  decisionStanding: Schema.NullOr(Schema.Array(Total)),
  result: Schema.NullOr(Result)
})

export const Team = Schema.Struct({
  teamName: Schema.String,
  date: Schema.String,
  isAdmin: Schema.Boolean,
  fixedDays: Schema.Array(Schema.Int),
  round: Schema.NullOr(Round)
})

export const Action = Schema.Union([
  Schema.Struct({ action: Schema.Literal("start") }),
  Schema.Struct({ action: Schema.Literal("join"), roundId: Schema.String, name: Schema.String }),
  Schema.Struct({ action: Schema.Literal("propose"), roundId: Schema.String, name: Schema.String, placeId: Schema.String }),
  Schema.Struct({ action: Schema.Literal("vote"), roundId: Schema.String, placeId: Schema.String, phase: VotingPhase }),
  Schema.Struct({ action: Schema.Literal("close"), roundId: Schema.String, phase: VotingPhase }),
  Schema.Struct({ action: Schema.Literal("restart"), roundId: Schema.String, phase: RoundPhase }),
  Schema.Struct({ action: Schema.Literal("setLunchDays"), days: Schema.Array(Schema.Int) })
])

export const History = Schema.Struct({
  entries: Schema.Array(Schema.Struct({ date: Schema.String, placeName: Schema.String })),
  nextCursor: Schema.NullOr(Schema.String)
})

export const RequestError = Schema.Struct({ error: Schema.String })
