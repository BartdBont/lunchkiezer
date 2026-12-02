import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { makeCentralPage } from "./central-page.ts"
import { makeRoundPage } from "./round-page.ts"
import { appBase, parseRoute } from "./route.ts"
import "./style.css"

const route = parseRoute(window.location.hash)
const app = document.getElementById("app")
if (!app) throw new Error("App container ontbreekt.")

window.addEventListener("hashchange", () => window.location.reload())
const mount = route.kind === "central"
  ? BrowserHost.mount(makeCentralPage(route.token, appBase(window.location)), {}, app)
  : BrowserHost.mount(makeRoundPage(route.token), {}, app)
Layer.launch(mount).pipe(Effect.runFork)
