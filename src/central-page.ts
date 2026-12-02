import { Component, Command, UiSchema } from "@effect/ui"
import { Button } from "@effect/ui-kit"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Redacted, Schema } from "effect"
import { CentralMessages, CentralTeam, makeCentralCommands } from "./central-api.ts"
import { createKey } from "./round-api.ts"
import { nextOperation } from "./operation.ts"
import { shareLink } from "./route.ts"
import { History, Team as RoundTeam } from "./schema.ts"
import { isCurrentDetail } from "./detail-requests.ts"

const View = Schema.Literals(["list", "create", "detail", "history"])
const Role = Schema.Literals(["team", "admin"])
const Pending = Schema.Struct({ name: Schema.String, operationId: Schema.String })

const CentralPageModel = Schema.Struct({
  view: View,
  teams: Schema.NullOr(Schema.Array(CentralTeam)),
  loading: Schema.Boolean,
  revision: Schema.Int,
  error: Schema.NullOr(Schema.String),
  retryable: Schema.Boolean,
  selected: Schema.NullOr(Schema.String),
  justCreated: Schema.Boolean,
  name: Schema.String,
  creating: Schema.Boolean,
  pending: Schema.NullOr(Pending),
  revealed: Schema.NullOr(Role),
  status: Schema.String,
  detailGeneration: Schema.Int,
  detailRound: Schema.NullOr(RoundTeam), roundLoading: Schema.Boolean, roundError: Schema.NullOr(Schema.String),
  historyGeneration: Schema.Int, history: Schema.NullOr(History), historyLoading: Schema.Boolean, historyError: Schema.NullOr(Schema.String)
})

const CentralPageMessage = UiSchema.TaggedEnum({
  OpenedList: {},
  OpenedCreate: {},
  OpenedTeam: { teamId: Schema.String },
  EditedName: { value: Schema.String },
  SubmittedCreate: { operationId: Schema.String },
  RequestedTeams: {},
  RequestedRound: {}, OpenedHistory: {}, RequestedHistory: {}, OpenedDetail: {},
  ToggledLink: { role: Role },
  PressedCopy: { link: Schema.Redacted(Schema.String), label: Schema.String },
  ...CentralMessages
})

type Model = typeof CentralPageModel.Type
type Message = typeof CentralPageMessage.Type
type H = Html.H<Message>
type Team = typeof CentralTeam.Type

const Content = Html.ref("CentralContent", "main")
const NameField = Html.ref("TeamName", "input")
const FocusContent = () => HtmlCommand.Focus.make({ ref: Content }).pipe(Command.asNoop)
const silent = () => Component.noop

function ActionButton(h: H, label: string, message: Message, tone = "primary", disabled = false) {
  return Button(h, { props: { disabled }, onPress: message }).class(`button ${tone}`).children(label)
}

function selectedTeam(model: Model) {
  return model.teams?.find(team => team.teamId === model.selected) ?? null
}

function titleFor(model: Model) {
  switch (model.view) {
    case "list": return "Teams"
    case "create": return "Team aanmaken"
    case "detail": return model.justCreated ? "Team aangemaakt" : selectedTeam(model)?.teamName ?? "Team"
    case "history": return "Teamgeschiedenis"
  }
}

const roles = {
  team: {
    title: "Teamlink",
    detail: "Deel deze link met het team.",
    missing: "Er is geen teamlink ingesteld.",
    copy: "Kopieer teamlink"
  },
  admin: {
    title: "Beheerlink",
    detail: "Alleen voor teambeheerders. Deel deze link niet met het team.",
    missing: "Er is geen aparte beheerlink ingesteld. Vraag de projectbeheerder om een beheercode toe te voegen.",
    copy: "Kopieer beheerlink"
  }
} as const

function AccessCard(h: H, model: Model, base: string, role: typeof Role.Type, token: Redacted.Redacted<string> | null) {
  const copy = roles[role]
  const id = `${role}-link`
  if (!token) {
    return h.section.key(role).class("ticket", "access").attr("aria-labelledby", `${id}-title`).children(
      h.div.class("access-head").children(
        h.h2.id(`${id}-title`).children(copy.title),
        h.p.class("meta").children(copy.missing)
      )
    )
  }
  const link = Redacted.make(shareLink(base, Redacted.value(token)))
  const shown = model.revealed === role
  return h.section.key(role).class("ticket", "access").attr("aria-labelledby", `${id}-title`).children(
    h.div.class("access-head").children(
      h.h2.id(`${id}-title`).children(copy.title),
      h.p.children(copy.detail)
    ),
    h.div.class("access-action").children(
      shown && h.p.class("access-link").id(id).children(Redacted.value(link)),
      ActionButton(h, copy.copy, CentralPageMessage.PressedCopy({ link, label: copy.title }), "secondary"),
      h.button.class("button quiet").attrs({ type: "button", "aria-expanded": String(shown), "aria-controls": id })
        .on("click", CentralPageMessage.ToggledLink({ role }))
        .children(`${copy.title} ${shown ? "verbergen" : "tonen"}`)
    )
  )
}

function ListBody(h: H, model: Model) {
  const teams = model.teams
  if (!teams) {
    return model.loading
      ? h.p.attr("role", "status").children("Teams laden…")
      : model.retryable && h.div.class("actions").children(
        ActionButton(h, "Opnieuw proberen", CentralPageMessage.RequestedTeams(), "secondary")
      )
  }
  return h.section.class("ticket").attr("aria-label", "Teams").children(
    teams.length === 0
      ? h.p.class("ticket-body meta").children("Nog geen teams.")
      : h.ul.class("team-list").children(teams.map(team =>
        h.li.key(team.teamId).children(
          h.span.class("team-list-name").children(team.teamName),
          ActionButton(h, "Bekijken", CentralPageMessage.OpenedTeam({ teamId: team.teamId }), "secondary")
            .attr("aria-label", `${team.teamName} bekijken`)
        )
      ))
  )
}

function CreateBody(h: H, model: Model) {
  const nameError = model.error === "Vul een teamnaam in."
  return h.form.class("form").attr("novalidate", "").on("submit", () => CentralPageMessage.SubmittedCreate({ operationId: createKey() }), {
    preventDefault: true
  }).children(
    h.section.class("ticket").attr("aria-labelledby", "new-team-title").children(
      h.h2.class("ticket-band").id("new-team-title").children("Nieuw team"),
      h.div.class("ticket-body").children(
        h.label.class("field").children(
          "Teamnaam",
          h.input.ref(NameField).class("text-input").attrs({
            type: "text", name: "teamName", autocomplete: "off", maxlength: "100",
            ...(nameError ? { "aria-invalid": "true", "aria-describedby": "team-error" } : {})
          }).value(model.name).on("input", ({ value }) => CentralPageMessage.EditedName({ value }))
        ),
        nameError && h.p.class("field-error").id("team-error").attr("role", "alert").children(model.error)
      )
    ),
    h.div.class("actions").children(
      h.button.class("button primary").attr("type", "submit").disabled(model.creating)
        .children(model.creating ? "Team aanmaken…" : "Team aanmaken"),
      ActionButton(h, "Terug", CentralPageMessage.OpenedList(), "secondary", model.creating)
    )
  )
}

function DetailBody(h: H, model: Model, base: string, team: Team | null) {
  const back = ActionButton(h, "Terug naar teams", CentralPageMessage.OpenedList(), model.justCreated ? "primary" : "secondary")
  if (!team) {
    return [
      model.loading
        ? h.p.attr("role", "status").children("Team laden…")
        : model.retryable
          ? ActionButton(h, "Opnieuw proberen", CentralPageMessage.RequestedTeams(), "secondary")
          : h.p.class("meta").children("Dit team is niet gevonden."),
      h.div.class("actions").children(back)
    ]
  }
  const round = model.detailRound?.round
  return [
    !model.justCreated && h.section.class("ticket").children(
      h.h2.class("ticket-band").children("Ronde van vandaag"),
      h.div.class("ticket-body detail-round").children(
        model.roundLoading ? h.p.children("Ronde laden…") : model.roundError
          ? h.div.class("stack").children(h.p.attr("role", "alert").children(model.roundError), ActionButton(h, "Opnieuw proberen", CentralPageMessage.RequestedRound(), "secondary"))
          : !round ? h.p.children("Vandaag is er nog geen lunchronde.")
            : h.div.class("detail-round").children(
              h.p.class("meta").children(round.phase === "open" ? "Ronde open" : round.phase === "decision" ? "Beslisronde" : "Ronde afgerond"),
              round.phase === "open" && team.adminToken && round.votesReceived !== null && round.participantCount != null &&
                h.p.children(`${round.votesReceived} van ${round.participantCount} deelnemers hebben gestemd`),
              round.phase === "open" && !team.adminToken && h.p.class("meta").children("Stemmenoverzicht niet beschikbaar zonder beheerlink."),
              round.phase === "result" && round.result && h.p.children(`Uitslag: ${round.places.find(place => place.id === round.result?.winnerId)?.name ?? "Onbekend"}`),
              round.phase !== "result" && (round.places.length
                ? h.div.children(h.p.children("Lunchplekken"), h.ul.class("detail-places").children(round.places.map(place => h.li.key(place.id).children(place.name))))
                : h.p.children("Nog geen lunchplekken."))
            )
      )
    ),
    !model.justCreated && ActionButton(h, "Teamgeschiedenis", CentralPageMessage.OpenedHistory(), "secondary"),
    model.justCreated ? h.div.class("stack").children(
      AccessCard(h, model, base, "team", team.teamToken),
      AccessCard(h, model, base, "admin", team.adminToken)
    ) : h.details.class("ticket team-links").children(
      h.summary.children("Team- en beheerlink"),
      h.div.class("stack team-links-content").children(
        AccessCard(h, model, base, "team", team.teamToken),
        AccessCard(h, model, base, "admin", team.adminToken)
      )),
    h.div.class("actions").children(back)
  ]
}

function HistoryBody(h: H, model: Model) {
  return [
    h.section.class("ticket").children(
      h.h2.class("ticket-band").children(selectedTeam(model)?.teamName ?? "Team"),
      h.div.class("ticket-body detail-round").children(
        model.history?.entries.length ? h.ul.class("detail-places").children(model.history.entries.map(item =>
          h.li.key(item.date).children(`${item.date} · ${item.placeName}`))) :
          !model.historyLoading && !model.historyError && h.p.children("Nog geen uitslagen."),
        model.historyLoading && h.p.attr("role", "status").children("Geschiedenis laden…"),
        model.historyError && h.p.attr("role", "alert").children(model.historyError),
        !model.historyLoading && (model.historyError || model.history?.nextCursor) &&
          ActionButton(h, model.historyError ? "Opnieuw proberen" : "Meer laden", CentralPageMessage.RequestedHistory(), "secondary")
      )
    ),
    ActionButton(h, "Terug naar team", CentralPageMessage.OpenedDetail(), "secondary")
  ]
}

export function makeCentralPage(token: string, base: string) {
  const { RequestTeams, CreateTeam, CopyLink, RequestDetailRound, RequestDetailHistory } = makeCentralCommands(Redacted.make(token))
  const leave = { revealed: null, status: "", error: null } as const

  return Html.component({ name: "CentralPage", model: CentralPageModel, message: CentralPageMessage }).make({
    init: $ => $.set({
      view: "list", teams: null, loading: !!token, revision: 0, error: token ? null : "Open de centrale beheerlink.",
      retryable: false, selected: null, justCreated: false, name: "", creating: false, pending: null,
      revealed: null, status: "", detailGeneration: 0, detailRound: null, roundLoading: false, roundError: null,
      historyGeneration: 0, history: null, historyLoading: false, historyError: null
    }).run(...(token ? [RequestTeams.make({ revision: 0 })] : [])),
    update: {
      OpenedList: $ => {
        if ($.model.creating) return $.model
        const revision = $.model.revision + 1
        return $.evolve({ view: "list", selected: null, justCreated: false, loading: !!token, revision,
          detailGeneration: $.model.detailGeneration + 1, historyGeneration: $.model.historyGeneration + 1, ...leave })
          .run(FocusContent(), ...(token ? [RequestTeams.make({ revision })] : []))
      },
      OpenedCreate: $ => $.evolve({ view: "create", ...leave }).run(HtmlCommand.focus(NameField, silent)),
      OpenedTeam: ($, { teamId }) => {
        const team = $.model.teams?.find(item => item.teamId === teamId)
        const credential = team?.adminToken ?? team?.teamToken
        const generation = $.model.detailGeneration + 1
        return $.evolve({ view: "detail", selected: teamId, justCreated: false, detailGeneration: generation,
          historyGeneration: $.model.historyGeneration + 1, detailRound: null, roundLoading: !!credential,
          roundError: credential ? null : "Er is geen teamlink beschikbaar.", history: null, historyLoading: false, historyError: null, ...leave })
          .run(FocusContent(), ...(credential ? [RequestDetailRound.make({ teamId, generation, credential })] : []))
      },
      RequestedRound: $ => {
        const team = selectedTeam($.model)
        const credential = team?.adminToken ?? team?.teamToken
        if (!team || !credential) return $.model
        const generation = $.model.detailGeneration + 1
        return $.evolve({ detailGeneration: generation, roundLoading: true, roundError: null })
          .run(RequestDetailRound.make({ teamId: team.teamId, generation, credential }))
      },
      ReceivedDetailRound: ($, { teamId, generation, team }) =>
        !isCurrentDetail($.model.selected, $.model.detailGeneration, $.model.view, teamId, generation, "detail")
          ? $.model : $.evolve({ detailRound: team, roundLoading: false, roundError: null }),
      FailedDetailRound: ($, { teamId, generation, error }) =>
        !isCurrentDetail($.model.selected, $.model.detailGeneration, $.model.view, teamId, generation, "detail")
          ? $.model : $.evolve({ roundLoading: false, roundError: error }),
      OpenedHistory: $ => {
        const team = selectedTeam($.model)
        const credential = team?.adminToken ?? team?.teamToken
        if (!team) return $.model
        const generation = $.model.historyGeneration + 1
        return $.evolve({ view: "history", historyGeneration: generation, history: null, historyLoading: !!credential,
          historyError: credential ? null : "Er is geen teamlink beschikbaar." })
          .run(FocusContent(), ...(credential ? [RequestDetailHistory.make({ teamId: team.teamId, generation, before: null, credential })] : []))
      },
      RequestedHistory: $ => {
        const team = selectedTeam($.model)
        const credential = team?.adminToken ?? team?.teamToken
        if (!team || !credential || $.model.historyLoading) return $.model
        const generation = $.model.historyGeneration + 1
        return $.evolve({ historyGeneration: generation, historyLoading: true, historyError: null })
          .run(RequestDetailHistory.make({ teamId: team.teamId, generation, before: $.model.history?.nextCursor ?? null, credential }))
      },
      ReceivedDetailHistory: ($, { teamId, generation, before, history }) =>
        !isCurrentDetail($.model.selected, $.model.historyGeneration, $.model.view, teamId, generation, "history")
          ? $.model : $.evolve({ history: { ...history, entries: before ? [...($.model.history?.entries ?? []), ...history.entries] : history.entries }, historyLoading: false, historyError: null }),
      FailedDetailHistory: ($, { teamId, generation, error }) =>
        !isCurrentDetail($.model.selected, $.model.historyGeneration, $.model.view, teamId, generation, "history")
          ? $.model : $.evolve({ historyLoading: false, historyError: error }),
      OpenedDetail: $ => {
        const team = selectedTeam($.model)
        const credential = team?.adminToken ?? team?.teamToken
        const generation = $.model.detailGeneration + 1
        return $.evolve({ view: "detail", justCreated: false, detailGeneration: generation, historyGeneration: $.model.historyGeneration + 1,
          roundLoading: !!credential, roundError: credential ? null : "Er is geen teamlink beschikbaar." })
          .run(FocusContent(), ...(team && credential ? [RequestDetailRound.make({ teamId: team.teamId, generation, credential })] : []))
      },
      EditedName: ($, { value }) => $.evolve({ name: value, error: null }),
      SubmittedCreate: ($, { operationId }) => {
        if ($.model.creating || !token) return $.model
        const name = $.model.name.trim()
        if (!name) return $.evolve({ error: "Vul een teamnaam in." }).run(HtmlCommand.focus(NameField, silent))
        const pending = nextOperation($.model.pending, name, operationId)
        return $.evolve({ creating: true, pending, error: null }).run(CreateTeam.make(pending))
      },
      CreatedTeam: ($, { teamId, operationId }) => {
        if ($.model.pending?.operationId !== operationId) return $.model
        const revision = $.model.revision + 1
        return $.evolve({
          creating: false, pending: null, name: "", view: "detail", selected: teamId, justCreated: true,
          loading: true, revision, ...leave
        }).run(FocusContent(), RequestTeams.make({ revision }))
      },
      FailedCreate: ($, { error, retryable, operationId }) => {
        if ($.model.pending?.operationId !== operationId) return $.model
        return $.evolve({ creating: false, error, retryable, pending: retryable ? $.model.pending : null })
      },
      RequestedTeams: $ => {
        if ($.model.loading || !token) return $.model
        const revision = $.model.revision + 1
        return $.evolve({ loading: true, revision, error: null }).run(RequestTeams.make({ revision }))
      },
      ReceivedTeams: ($, { teams, revision }) => {
        if (revision !== $.model.revision) return $.model
        return $.evolve({ teams, loading: false, error: null })
      },
      FailedTeams: ($, { error, retryable, revision }) => {
        if (revision !== $.model.revision) return $.model
        return $.evolve({ loading: false, error, retryable })
      },
      ToggledLink: ($, { role }) => $.evolve({ revealed: $.model.revealed === role ? null : role }),
      PressedCopy: ($, { link, label }) => $.evolve({ status: "", error: null }).run(CopyLink.make({ link, label })),
      CopiedLink: ($, { label }) => $.evolve({ status: `${label} gekopieerd.` }),
      FailedCopy: ($, { label }) => $.evolve({ error: `${label} kopiëren lukte niet. Kies ${label.toLowerCase()} tonen en kopieer hem zelf.` })
    },
    view: (h, model) => {
      const team = selectedTeam(model)
      return h.div.class("page").children(
        h.header.class("column team").children(h.p.class("team-name").children("Lunchkiezer")),
        h.main.class("column").ref(Content).attrs({ tabindex: "-1", "aria-labelledby": "screen-title" }).children(
          h.div.class("lead").children(
            h.div.children(
              h.h1.id("screen-title").children(titleFor(model)),
              model.view === "detail" && model.justCreated && team && h.p.class("lead-detail").children(team.teamName)
            ),
            model.view === "list" && model.teams &&
              ActionButton(h, "Team aanmaken", CentralPageMessage.OpenedCreate(), "primary").class("lead-action")
          ),
          h.div.attr("role", "alert").class("error").children(model.view === "create" && model.error === "Vul een teamnaam in." ? "" : model.error ?? ""),
          h.p.class("meta status").attr("role", "status").children(model.status),
          model.view === "list" ? ListBody(h, model)
            : model.view === "create" ? CreateBody(h, model)
              : model.view === "history" ? HistoryBody(h, model) : DetailBody(h, model, base, team)
        )
      )
    }
  })
}
