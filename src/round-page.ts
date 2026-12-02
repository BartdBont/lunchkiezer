import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Button } from "@effect/ui-kit"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { createKey, makeRequestHistory, makeRequestRound, makeSession, RequestMessages } from "./round-api.ts"
import { Action, History, Round, Team } from "./schema.ts"

const View = Schema.Literals(["round", "history", "settings"])
const Panel = Schema.Literals(["round", "vote", "propose", "close", "restart"])
const RoundPageModel = Schema.Struct({
  team: Schema.NullOr(Team),
  view: View,
  panel: Panel,
  text: Schema.String,
  selected: Schema.NullOr(Schema.String),
  requestId: Schema.String,
  animateProposalEntry: Schema.Boolean,
  days: Schema.Array(Schema.Int),
  error: Schema.NullOr(Schema.String),
  retryable: Schema.Boolean,
  saving: Schema.Boolean,
  refreshing: Schema.Boolean,
  revision: Schema.Int,
  history: History.fields.entries,
  historyCursor: Schema.NullOr(Schema.String),
  historyLoaded: Schema.Boolean,
  historyLoading: Schema.Boolean,
  historyRevision: Schema.Int
})

const RoundPageMessage = UiSchema.TaggedEnum({
  RequestedRefresh: {},
  OpenedView: { view: View },
  OpenedPanel: { panel: Panel },
  OpenedProposal: { requestId: Schema.String, fromPointer: Schema.Boolean },
  CancelledProposal: { fromPointer: Schema.Boolean },
  EditedText: { value: Schema.String },
  SelectedPlace: { id: Schema.String },
  ToggledDay: { day: Schema.Int, on: Schema.Boolean },
  RequestedHistory: {},
  Submitted: { action: Action },
  ...RequestMessages
})

type RoundPageModel = typeof RoundPageModel.Type
type RoundPageMessage = typeof RoundPageMessage.Type
type H = Html.H<RoundPageMessage>
type Team = typeof Team.Type
type Round = typeof Round.Type

const Content = Html.ref("RoundContent", "main")
const HistoryRow = Html.ref("HistoryRow", "li")
const ProposalButton = Html.ref("ProposalButton", "button")
const PlaceName = Html.ref("PlaceName", "input")
const FocusContent = () => HtmlCommand.Focus.make({ ref: Content }).pipe(Command.asNoop)
const CelebrateWinner = Command.make(
  "CelebrateWinner",
  { args: {}, mode: "switch" },
  () => Effect.tryPromise(async signal => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
    const { default: confetti } = await import("canvas-confetti")
    if (signal.aborted) return

    const canvas = document.createElement("canvas")
    canvas.className = "confetti"
    canvas.setAttribute("aria-hidden", "true")
    const fire = confetti.create(canvas, { resize: true, disableForReducedMotion: true })
    const options = {
      particleCount: 85,
      spread: 68,
      startVelocity: 55,
      ticks: 105,
      colors: ["#ffe45c", "#e65f76", "#43b49c", "#6279dc", "#ed9e4b"]
    }

    document.body.append(canvas)
    signal.addEventListener("abort", fire.reset, { once: true })
    try {
      await Promise.all([
        fire({ ...options, angle: 62, origin: { x: 0.08, y: 0.86 } }),
        fire({ ...options, angle: 118, origin: { x: 0.92, y: 0.86 } }),
        fire({
          ...options,
          particleCount: 55,
          spread: 108,
          startVelocity: 40,
          shapes: ["star", "square", "circle"],
          origin: { x: 0.5, y: 0.94 }
        })
      ])
    } finally {
      canvas.remove()
      signal.removeEventListener("abort", fire.reset)
    }
  }).pipe(Effect.ignore)
)
const silent = () => Component.noop
const dayLabel = new Intl.DateTimeFormat("nl-NL", {
  weekday: "short", day: "numeric", month: "short", timeZone: "UTC"
})
const pastYearLabel = new Intl.DateTimeFormat("nl-NL", {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC"
})
const weekdays = ["Maandag", "Dinsdag", "Woensdag", "Donderdag", "Vrijdag"]

function noon(date: string) {
  return new Date(`${date}T12:00:00Z`)
}

function isWeekday(day: number) {
  return day >= 1 && day <= weekdays.length
}

function isFixedDay(team: Team) {
  const day = noon(team.date).getUTCDay()
  return isWeekday(day) && team.fixedDays.includes(day)
}

function votesLabel(votes: number) {
  return `${votes} ${votes === 1 ? "stem" : "stemmen"}`
}

function turnoutLabel(round: Round) {
  const { votesReceived, participantCount } = round
  if (votesReceived === null) return null
  if (participantCount == null) return `${votesLabel(votesReceived)} binnen`
  if (participantCount === 0) return "Nog geen deelnemers"
  const participants = participantCount === 1 ? "deelnemer" : "deelnemers"
  return `${votesReceived} van ${participantCount} ${participants} ${votesReceived === 1 ? "heeft" : "hebben"} gestemd`
}

function ActionButton(
  h: H,
  label: string,
  message: RoundPageMessage,
  tone = "primary",
  disabled = false
) {
  return Button(h, {
    props: { disabled },
    onPress: message
  }).class(`button ${tone}`).children(label)
}

const plusPath = "M12 5v14M5 12h14"
const crossPath = "M6 6l12 12M18 6L6 18"

function Icon(h: H, d: string) {
  return h.svg.class("icon").attrs({
    viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    "stroke-width": "2", "stroke-linecap": "round", "aria-hidden": "true"
  }).children(h.path.attr("d", d))
}

function IconAction(h: H, type: "submit" | "button", label: string, name: string, d: string, disabled: boolean) {
  return h.button.class("button", "icon-action").attrs({ type, "aria-label": name }).disabled(disabled)
    .children(Icon(h, d), h.span.class("icon-action-label").children(label))
}

function TextField(h: H, label: string, value: string, kind: "name" | "place") {
  const input = h.input.class("text-input")
    .attrs({
      type: "text",
      name: kind,
      autocomplete: kind === "name" ? "given-name" : "off",
      maxlength: kind === "name" ? "60" : "100",
      required: ""
    })
    .value(value)
    .on("input", ({ value }) => RoundPageMessage.EditedText({ value }))
  return kind === "place"
    ? h.label.class("field").children(
      h.span.class("sr-only").children(label),
      input.attr("placeholder", "Naam lunchplek").ref(PlaceName)
    )
    : h.label.class("field").children(label, input)
}

function PlaceOptions(h: H, places: Round["places"], selected: string | null, mark: string) {
  return h.fieldset.children(
    h.legend.class("sr-only").children("Kies één lunchplek"),
    h.div.class("stack").children(places.map(place =>
      h.label.key(place.id).class("option").style({ "--place-transition": `place-${place.id}` }).children(
        h.input
          .attrs({ type: "radio", name: "lunchplek", value: place.id, required: "" })
          .checked(place.id === selected)
          .on("change", RoundPageMessage.SelectedPlace({ id: place.id })),
        h.span(place.name),
        place.id === selected && h.span.class("choice-mark").attr("aria-hidden", "true").children(mark)
      )
    ))
  )
}

function Submit(h: H, label: string, disabled: boolean, tone = "primary") {
  return h.button.class(`button ${tone}`).attr("type", "submit").disabled(disabled).children(label)
}

function Form(h: H, action: typeof Action.Type) {
  return h.form.class("form").on("submit", RoundPageMessage.Submitted({ action }), {
    preventDefault: true
  })
}

function canAct(team: Team, round: Round) {
  return team.isAdmin || round.isStarter
}

function findWinner(result: Round["result"]) {
  return result?.totals.find(place => place.id === result.winnerId)
}

function hasNewWinner(previous: Round | null | undefined, round: Round | null) {
  if (round?.phase !== "result" || previous?.id !== round.id || previous.phase === "result") return false
  const { result } = round
  const winner = findWinner(result)
  if (!result || !winner || result.decidedByStarter) return false
  return winner.votes > 0 && result.totals.every(place => place.id === winner.id || place.votes < winner.votes)
}

function screen(model: RoundPageModel) {
  const { team, panel } = model
  if (!team) return "load"
  if (model.view === "history") return "history"
  if (model.view === "settings" && team.isAdmin) return "settings"
  const round = team.round
  if (!round) return "start"
  if (panel === "restart" && canAct(team, round)) return panel
  if (round.phase === "result") return "result"
  if (panel === "close" && canAct(team, round)) return panel
  if (!round.ownName) return "join"
  if (panel === "propose" || panel === "vote") return "vote"
  if (round.phase === "decision") return "vote"
  return round.ownVote ? "saved" : "vote"
}

function titleFor(model: RoundPageModel, current: ReturnType<typeof screen>) {
  const round = model.team?.round
  switch (current) {
    case "load": return "Lunchkiezer"
    case "start": return model.team && isFixedDay(model.team) ? "Wat gaan we vandaag eten?" : "Samen lunchen?"
    case "join": return "Doe mee met de lunchronde"
    case "vote": return round?.phase === "decision" ? "Beslisronde" : "Waar lunchen we vandaag?"
    case "saved": {
      const place = round?.places.find(place => place.id === round.ownVote)
      return place ? `Je stemt op ${place.name}` : "Je stem is opgeslagen"
    }
    case "close": return round?.phase === "decision" ? "Beslisronde sluiten?" : "Ronde sluiten?"
    case "restart": return "Ronde opnieuw starten?"
    case "result": return "Uitslag van de lunchronde"
    case "history": return "Teamgeschiedenis"
    case "settings": return "Vaste lunchdagen"
  }
}

function openPanel(panel: typeof Panel.Type) {
  return RoundPageMessage.OpenedPanel({ panel })
}

function openView(view: typeof View.Type) {
  return RoundPageMessage.OpenedView({ view })
}

function CloseControl(h: H, team: Team, round: Round, saving: boolean, tone = "secondary") {
  if (!canAct(team, round)) return null
  if (round.phase === "decision") {
    return round.canClose
      ? ActionButton(h, "Beslisronde sluiten", openPanel("close"), tone, saving)
      : h.div.class("stack").children(
        h.p.class("meta").id("close-reason").children("Sluiten kan zodra één plek voorstaat."),
        h.button.class("button secondary").attrs({
          type: "button", "aria-describedby": "close-reason"
        }).disabled(true).children("Beslisronde sluiten")
      )
  }
  const turnout = turnoutLabel(round)
  if (turnout === null) return null
  return h.div.class("close-progress").children(
    h.p.class("meta").children(turnout),
    round.canClose && ActionButton(h, "Ronde sluiten", openPanel("close"), tone, saving)
  )
}

type Standing = NonNullable<Round["decisionStanding"]>

function VoteTotals(h: H, standing: Standing) {
  return h.ul.class("totals").children(standing.map(place =>
    h.li.key(place.id).children(h.span(place.name), h.span(votesLabel(place.votes)))
  ))
}

function DecisionStanding(h: H, round: Round, selected: string | null) {
  const standing = round.decisionStanding
  if (!standing?.length) return null
  const showPreview = selected !== null && selected !== round.ownVote

  return h.section.class("stack").attr("aria-labelledby", "standing-title").children(
    h.h2.id("standing-title").children("Tussenstand"),
    h.table.class("standing").attr("aria-labelledby", "standing-title").children(
      h.thead.children(
        h.tr.children(
          h.th.attr("scope", "col").children("Lunchplek"),
          h.th.attr("scope", "col").children("Nu"),
          showPreview && h.th.attr("scope", "col").children("Na opslaan")
        )
      ),
      h.tbody.children(standing.map(place =>
        h.tr.key(place.id).children(
          h.th.attr("scope", "row").children(place.name),
          h.td(votesLabel(place.votes)),
          showPreview && h.td(votesLabel(
            place.votes + Number(place.id === selected) - Number(place.id === round.ownVote)
          ))
        )
      ))
    )
  )
}

function HistoryBody(h: H, model: RoundPageModel) {
  const back = ActionButton(h, "Terug", openView("round"), "secondary")
  const status = h.p.class("meta status").attr("role", "status").children(
    model.historyLoading ? (model.historyLoaded ? "Oudere rondes laden…" : "Teamgeschiedenis laden…") : ""
  )
  if (!model.historyLoaded) {
    return [
      status,
      h.div.class("actions").children(
        model.error && !model.historyLoading &&
          ActionButton(h, "Opnieuw proberen", RoundPageMessage.RequestedHistory(), "secondary"),
        back
      )
    ]
  }
  return [
    model.history.length === 0
      ? h.p.class("meta").children("Nog geen afgeronde lunchrondes.")
      : h.ol.class("history").attr("aria-label", "Afgeronde lunchrondes").children(model.history.map((entry, index) =>
        h.li.key(entry.date).ref(HistoryRow.at(index)).attr("tabindex", "-1").children(
          h.span(entry.placeName),
          h.time.attr("datetime", entry.date).children(
            (entry.date.slice(0, 4) === model.team?.date.slice(0, 4) ? dayLabel : pastYearLabel).format(noon(entry.date))
          )
        )
      )),
    status,
    h.div.class("actions").children(
      model.historyCursor !== null && Button(h, {
        props: { disabled: model.historyLoading, focusableWhenDisabled: true },
        onPress: RoundPageMessage.RequestedHistory()
      }).class("button secondary").children("Oudere rondes tonen"),
      back
    )
  ]
}

function SettingsBody(h: H, model: RoundPageModel) {
  const days = [...model.days].sort((a, b) => a - b)
  return Form(h, { action: "setLunchDays", days }).children(
    h.fieldset.children(
      h.legend.class("sr-only").children("Vaste lunchdagen"),
      h.div.class("days ticket").children(weekdays.map((label, index) => {
        const day = index + 1
        return h.label.key(String(day)).class("day").children(
          h.span(label),
          h.input
            .attrs({ type: "checkbox", name: "dag", value: String(day) })
            .checked(model.days.includes(day))
            .on("change", ({ checked }) => RoundPageMessage.ToggledDay({ day, on: checked }))
        )
      }))
    ),
    h.div.class("actions").children(
      Submit(h, "Dagen opslaan", model.saving),
      ActionButton(h, "Terug", openView("round"), "secondary", model.saving)
    )
  )
}

function RoundBody(h: H, model: RoundPageModel) {
  const { team, saving } = model
  if (!team) {
    if (!model.error) return h.p.attr("role", "status").children("Lunchronde laden…")
    return model.retryable && h.div.class("actions").children(
      ActionButton(h, "Opnieuw proberen", RoundPageMessage.RequestedRefresh(), "secondary", model.refreshing)
    )
  }

  const current = screen(model)
  if (current === "history") return HistoryBody(h, model)
  if (current === "settings") return SettingsBody(h, model)

  const historyButton = (label: string, tone: string) =>
    ActionButton(h, label, openView("history"), tone, saving)

  const round = team.round
  if (!round) {
    return [
      h.section.class("ticket").children(
        h.div.class("ticket-band").children(h.h1.id("screen-title").children(titleFor(model, current))),
        h.div.class("ticket-body").children(
          ActionButton(h, "Start lunchronde", RoundPageMessage.Submitted({ action: { action: "start" } }), "primary", saving)
        )
      ),
      h.div.class("actions start-actions").children(historyButton("Teamgeschiedenis", "secondary"))
    ]
  }

  const roundId = round.id
  const phase = round.phase === "decision" ? "decision" : "open"
  const selected = phase === "decision" ? model.selected ?? round.ownVote : model.selected
  const closeControl = CloseControl(h, team, round, saving)
  const restartControl = canAct(team, round) &&
    ActionButton(h, "Ronde opnieuw starten", openPanel("restart"), "secondary", saving)
  const backButton = ActionButton(h, "Terug", openPanel("round"), "secondary", saving)

  switch (current) {
    case "join":
      return Form(h, { action: "join", roundId, name: model.text }).children(
        TextField(h, "Voornaam", model.text, "name"),
        DecisionStanding(h, round, null),
        h.div.class("actions").children(Submit(h, "Meedoen", saving), closeControl, restartControl)
      )
    case "close": {
      const turnout = phase === "open" ? turnoutLabel(round) : null
      return [
        h.div.class("stack").children(
          turnout !== null && h.p.class("meta").children(turnout),
          h.p(phase === "open"
            ? "Bij gelijkspel volgt een beslisronde. Anders staat de uitslag vast."
            : "Na het sluiten staat de uitslag vast.")
        ),
        h.div.class("actions").children(
          round.canClose
            ? ActionButton(h, phase === "decision" ? "Sluit beslisronde" : "Sluit lunchronde",
              RoundPageMessage.Submitted({ action: { action: "close", roundId, phase } }), "primary", saving)
            : closeControl,
          backButton
        )
      ]
    }
    case "restart":
      return [
        round.phase === "result" && h.p("De uitslag verdwijnt uit de teamgeschiedenis."),
        h.p("Alle voorstellen en stemmen vervallen. Iedereen moet opnieuw meedoen via dezelfde teamlink."),
        h.div.class("actions").children(
          ActionButton(h, "Start opnieuw",
            RoundPageMessage.Submitted({ action: { action: "restart", roundId, phase: round.phase } }), "primary", saving),
          backButton
        )
      ]
    case "saved": {
      const place = round.places.find(place => place.id === round.ownVote)
      return [
        h.section.class("ticket").children(
          h.div.class("ticket-band").children(
            place && h.p.class("ticket-kicker").attr("aria-hidden", "true").children("Je stem is opgeslagen"),
            h.h1.id("screen-title").children(place
              ? [h.span.class("sr-only").children("Je stemt op "), place.name]
              : ["Je stem is opgeslagen"])
          )
        ),
        h.div.class("actions").children(ActionButton(h, "Stem wijzigen", openPanel("vote"), "secondary", saving)),
        restartControl && h.div.class("actions saved-round-actions").children(
          CloseControl(h, team, round, saving, "primary"), restartControl
        )
      ]
    }
    case "vote": {
      const hasPlaces = round.places.length > 0
      const proposing = phase === "open" && model.panel === "propose"
      const proposal = phase === "open" && (proposing
        ? Form(h, { action: "propose", roundId, name: model.text, placeId: model.requestId })
          .class("proposal-row", model.animateProposalEntry && "proposal-enter")
          .style({ "--place-transition": `place-${model.requestId}` }).children(
            TextField(h, "Naam van de lunchplek", model.text, "place"),
            IconAction(h, "submit", "Toevoegen", "Lunchplek toevoegen", plusPath, saving),
            IconAction(h, "button", "Annuleren", "Voorstel annuleren", crossPath, saving)
              .on("click", ({ pointerType }) => RoundPageMessage.CancelledProposal({ fromPointer: pointerType !== "" }))
          )
        : h.button.ref(ProposalButton).class("button", "proposal-trigger", "outline")
          .attr("type", "button").disabled(saving)
          .on("click", ({ pointerType }) => RoundPageMessage.OpenedProposal({
            requestId: createKey(), fromPointer: pointerType !== ""
          }))
          .children(Icon(h, plusPath), "Lunchplek voorstellen"))
      return h.div.class("ballot").children(
        hasPlaces || proposing
          ? h.section.class("ticket").attr("aria-labelledby", "menu-title").children(
            h.h2.class("ticket-band").id("menu-title").children(phase === "open" ? "Op het menu" : "Kies een lunchplek"),
            hasPlaces && Form(h, { action: "vote", roundId, placeId: selected ?? "", phase }).id("vote-form").children(
              PlaceOptions(h, round.places, selected, phase === "open"
                ? "Geselecteerd"
                : selected === round.ownVote ? "Jouw stem" : "Nieuwe keuze")
            ),
            proposal && h.div.class("ticket-body").children(proposal)
          )
          : [h.p.class("meta").children("Nog niemand heeft een plek voorgesteld."), proposal],
        DecisionStanding(h, round, selected),
        (hasPlaces || closeControl || restartControl) &&
          h.div.class("actions").children(
            hasPlaces &&
              Submit(h, "Stem opslaan", saving || (phase === "decision" && selected === round.ownVote))
                .attr("form", "vote-form"),
            closeControl, restartControl
          )
      )
    }
    case "result": {
      const result = round.result
      const winner = findWinner(result)
      if (!result || !winner) return [
        h.h1.id("screen-title").children("Uitslag"),
        h.p("De uitslag kon niet worden geladen. Ververs de pagina om het opnieuw te proberen.")
      ]
      const others = result.totals.filter(place => place.id !== winner.id)
      return [
        h.article.class("ticket").children(
          h.div.class("ticket-band").children(
            h.p.class("ticket-kicker").attr("aria-hidden", "true").children("Vandaag lunchen we bij"),
            h.h1.class("winner-name").id("screen-title").children(
              h.span.class("sr-only").children("Uitslag: "),
              winner.name
            )
          ),
          h.div.class("ticket-body").children(
            h.p.children(h.span.class("winner-votes").children(votesLabel(winner.votes))),
            result.decidedInRunoff
              ? h.p.class("meta").children("Gekozen in de beslisronde.")
              : result.decidedByStarter && h.p.class("meta").children("Gekozen door de starter bij gelijkspel.")
          )
        ),
        others.length > 0 && h.section.class("stack").children(
          h.h2("Overige stemmen"),
          VoteTotals(h, others)
        ),
        h.div.class("actions").children(historyButton("Teamgeschiedenis bekijken", "secondary"), restartControl)
      ]
    }
  }
}

export function makeRoundPage(teamKey: string) {
  const session = makeSession(teamKey)
  const RequestRound = makeRequestRound(session)
  const RequestHistory = makeRequestHistory(session)
  const loadingHistory = { history: [], historyCursor: null, historyLoaded: false, historyLoading: true }

  return Html.component({ name: "RoundPage", model: RoundPageModel, message: RoundPageMessage }).make({
    init: $ => $.set({
      team: null, view: "round", panel: "round", selected: null, text: "", requestId: "", animateProposalEntry: false, days: [],
      error: null, retryable: false, saving: false, refreshing: true, revision: 0,
      history: [], historyCursor: null, historyLoaded: false, historyLoading: false, historyRevision: 0
    }).run(RequestRound.make({ revision: 0 })),
    subscriptions: ({ model }) => {
      const interval = model.team?.round?.phase === "result" ? "10 seconds" : "3 seconds"
      return [
        !!teamKey && Subscription.make(`RefreshRound:${interval}`, Stream.tick(interval).pipe(
          Stream.drop(1),
          Stream.map(() => RoundPageMessage.RequestedRefresh())
        )),
        !!teamKey && HtmlSubscription.onWindow("focus", RoundPageMessage.RequestedRefresh())
      ]
    },
    update: {
      RequestedRefresh: $ => {
        if ($.model.saving || $.model.refreshing) return $.model
        return $.evolve({ refreshing: true }).run(RequestRound.make({ revision: $.model.revision }))
      },
      OpenedView: ($, { view }) => {
        if ($.model.saving) return $.model
        const step = $.evolve({
          view, panel: "round", selected: null, text: "", requestId: "", error: null,
          days: view === "settings" ? $.model.team?.fixedDays.filter(isWeekday) ?? [] : $.model.days
        })
        if (view !== "history") return step.run(FocusContent())
        const historyRevision = $.model.historyRevision + 1
        return step.evolve({ ...loadingHistory, historyRevision })
          .run(FocusContent(), RequestHistory.make({ revision: historyRevision, before: null }))
      },
      OpenedProposal: ($, { requestId, fromPointer }) => {
        if ($.model.saving) return $.model
        return $.evolve({ panel: "propose", text: "", requestId, animateProposalEntry: fromPointer, error: null })
          .run(HtmlCommand.focus(PlaceName, silent))
      },
      CancelledProposal: ($, { fromPointer }) => {
        if ($.model.saving) return $.model
        const step = $.evolve({ panel: "vote", text: "", requestId: "", error: null })
          .run(HtmlCommand.focus(ProposalButton, silent))
        return fromPointer ? step.viewTransition(["proposal-exit"]) : step
      },
      OpenedPanel: ($, { panel }) => {
        if ($.model.saving) return $.model
        return $.evolve({
          panel, text: "", requestId: "", error: null,
          selected: panel === "vote" ? $.model.team?.round?.ownVote ?? null : null
        }).run(FocusContent())
      },
      EditedText: ($, { value }) => $.evolve({ text: value, error: null }),
      SelectedPlace: ($, { id }) => $.evolve({ selected: id, error: null }),
      ToggledDay: ($, { day, on }) => $.evolve({
        days: on ? [...$.model.days.filter(d => d !== day), day] : $.model.days.filter(d => d !== day),
        error: null
      }),
      RequestedHistory: $ => {
        const { historyLoaded, historyLoading, historyCursor } = $.model
        if (historyLoading || (historyLoaded && historyCursor === null)) return $.model
        const historyRevision = $.model.historyRevision + 1
        return $.evolve({ historyLoading: true, historyRevision, error: null }).run(
          RequestHistory.make({ revision: historyRevision, before: historyLoaded ? historyCursor : null })
        )
      },
      ReceivedHistory: ($, { history, revision }) => {
        if (revision !== $.model.historyRevision || $.model.view !== "history") return $.model
        const firstNew = $.model.history.length
        const step = $.evolve({
          history: [...$.model.history, ...history.entries],
          historyCursor: history.nextCursor,
          historyLoaded: true,
          historyLoading: false,
          error: null
        })
        return $.model.historyLoaded && history.entries.length > 0
          ? step.run(HtmlCommand.focus(HistoryRow.at(firstNew), silent))
          : step
      },
      FailedHistory: ($, { error, revision }) => {
        if (revision !== $.model.historyRevision || $.model.view !== "history") return $.model
        return $.evolve({ historyLoading: false, error })
      },
      Submitted: ($, { action }) => {
        if ($.model.saving) return $.model
        if ("name" in action && !action.name.trim()) return $.evolve({ error: "Vul een naam in." })
        const revision = $.model.revision + 1
        return $.evolve({ revision, saving: true, error: null }).run(RequestRound.make({ action, revision }))
      },
      ReceivedRound: ($, { team, revision, changed }) => {
        if (revision !== $.model.revision) return $.evolve({ refreshing: false })
        const previous = $.model.team?.round
        const round = team.round
        const proposalAdded = changed && $.model.panel === "propose" && round?.phase === "open" &&
          round.id === previous?.id && round.places.some(place => place.id === $.model.requestId)
        const resetPanel = changed || previous?.id !== round?.id || previous?.phase !== round?.phase
        const leaveSettings = changed && $.model.view === "settings"
        const onRound = $.model.view === "round" || leaveSettings
        const celebrate = $.model.view === "round" && hasNewWinner(previous, round)
        const step = $.evolve({
          team,
          saving: false,
          refreshing: changed ? $.model.refreshing : false,
          ...(leaveSettings ? { view: "round" } as const : {}),
          ...(proposalAdded ? { panel: "vote", text: "", requestId: "" } as const
            : resetPanel ? { panel: "round", selected: null, text: "", requestId: "" } as const : {}),
          error: (resetPanel && onRound) || !$.model.team ? null : $.model.error
        })
        if (celebrate) return step.run(FocusContent(), CelebrateWinner.make({}).pipe(Command.asNoop))
        if (proposalAdded) {
          return step.run(HtmlCommand.focus(ProposalButton, silent)).viewTransition(["proposal-exit", "proposal-add"])
        }
        if ($.model.view === "history" && previous && round && previous.id !== round.id &&
            $.model.team?.date === team.date) {
          const historyRevision = $.model.historyRevision + 1
          return step.evolve({ ...loadingHistory, historyRevision, error: null })
            .run(RequestHistory.make({ revision: historyRevision, before: null }))
        }
        return resetPanel && onRound ? step.run(FocusContent()) : step
      },
      FailedRequest: ($, { error, retryable, revision, changed }) => {
        if (revision !== $.model.revision) return $.evolve({ refreshing: false })
        return $.evolve({
          saving: false,
          refreshing: changed ? $.model.refreshing : false,
          error: changed || !$.model.team ? error : $.model.error,
          retryable
        })
      }
    },
    view: (h, model) => {
      const current = screen(model)
      const { team } = model

      return h.div.class("page").children(
        team && h.header.class("column team").children(
          h.p.class("team-name").children(team.teamName),
          h.div.class("team-meta").children(
            team.isAdmin && (current === "settings"
              ? h.span.class("admin-label").attr("aria-current", "page").children("Beheer")
              : ActionButton(h, "Beheer", openView("settings"), "quiet", model.saving)
                .attr("aria-label", "Beheer: vaste lunchdagen")),
            h.time.class("meta").attr("datetime", team.date).children(dayLabel.format(noon(team.date)))
          )
        ),
        h.main.class("column")
          .ref(Content).attrs({ tabindex: "-1", "aria-labelledby": "screen-title" }).children(
          current !== "result" && current !== "saved" && current !== "start" && h.div.class("screen-title").children(
            h.h1.id("screen-title").children(titleFor(model, current)),
            current === "vote" && team?.round?.phase === "decision" &&
              h.p.class("meta").children(team.round.ownVote
                ? "Deze plekken eindigden gelijk. Je eerdere stem telt mee."
                : "Deze plekken eindigden gelijk. Kies een lunchplek."),
            current === "vote" && team?.round?.phase === "open" && team.round.isStarter &&
              h.p.class("meta").children("Jij bent de starter.")
          ),
          h.div.attr("role", "alert").class("error").children(model.error ?? ""),
          RoundBody(h, model)
        )
      )
    }
  })
}
