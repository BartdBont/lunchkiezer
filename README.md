# Lunchkiezer

Een gedeelde lunchronde voor Online Concepts. De frontend gebruikt Effect UI. Een Cloudflare Worker bewaart rondes, resultaten en vaste lunchdagen in D1.

## Lokaal draaien

Installeer de afhankelijkheden en maak voor een nieuwe lokale installatie twee verschillende toegangscodes aan:

```sh
pnpm install
(umask 077; set -C; printf 'TEAM_TOKEN=%s\nADMIN_TOKEN=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > .dev.vars)
pnpm db:local
```

Heb je al een `.dev.vars`, behoud dan `TEAM_TOKEN`, voeg een afzonderlijke `ADMIN_TOKEN` toe en voer `pnpm db:local` opnieuw uit.

Start in twee terminals:

```sh
pnpm dev:api
```

```sh
pnpm dev
```

Open de teamlink `http://localhost:5173/#<teamcode>` met de waarde van `TEAM_TOKEN` uit `.dev.vars`. Gebruik voor de beheerlink dezelfde URL met de waarde van `ADMIN_TOKEN`. De beheerlink geeft toegang tot **Vaste lunchdagen** en laat een beheerder een ronde sluiten zonder eerst als deelnemer mee te doen.

Open op telefoons die de ontwikkelcomputer op wifi kunnen bereiken de **Network**-URL die Vite toont, met dezelfde teamcode achter `#`. Beide telefoons gebruiken dezelfde lokale database via Vite.

Voor twee deelnemers op één apparaat gebruik je twee browserprofielen. Dezelfde browser herkent je bij verversen. Per dag (Nederlandse tijd) kan het team één ronde starten.

## Centraal teambeheer configureren

Voer de D1-migraties uit voordat je de nieuwe Worker uitrolt. Behoud de bestaande `TEAM_TOKEN` en `ADMIN_TOKEN`: die blijven toegang geven tot Online Concepts en worden niet in D1 opgeslagen. Stel daarnaast twee **verschillende**, willekeurige geheimen in als Worker secrets: `CENTRAL_TOKEN` en `CREDENTIAL_KEY`. Beide moeten 64 kleine hexadecimale tekens zijn; genereer ze onafhankelijk, bijvoorbeeld elk met `openssl rand -hex 32`. Voeg deze lokaal veilig toe aan de bestaande `.dev.vars`; overschrijf het bestand niet. Gebruik voor productie het secretbeheer van Cloudflare, niet de broncode.

Bewaar de centrale beheerlink zeer zorgvuldig: de centrale code geeft toegang tot alle team- en beheerlinks. Deel de encryptiesleutel nooit als link. Bewaar een veilige back-up van `CREDENTIAL_KEY`: verlies of wijziging maakt bestaande nieuwe teamlinks niet meer centraal terughaalbaar. Herstel dan eerst de oorspronkelijke sleutel; er is geen automatische sleutelrotatie of herstel. De Worker weigert centraal beheer bij ontbrekende, ongeldige of conflicterende instellingen en als een eerder gebruikte sleutel niet overeenkomt. De bestaande teamlinks blijven werken.

Open centraal teambeheer met `http://localhost:5173/#beheer/<centrale code>`. Daar maak je teams aan en kopieer je per team de teamlink (`#<teamcode>`) en de beheerlink (`#<beheercode>`). De frontend stelt die links samen met de eigen origin en het eigen pad. Een link zie je alleen als je **Link tonen** kiest. Bestaande teamlinks blijven gewoon werken.

De browser haalt eerst met de link het team op (`GET /api/team`). Daarna bewaart hij de deelnemers- en startersleutel per team-ID. Zo delen de team- en beheerlink van één team dezelfde identiteit en blijven teams van elkaar gescheiden. Oude sleutels per link worden niet overgezet; bestaande sleutels per team blijven behouden.

### Backendcontract

Alle endpoints gebruiken `Authorization: Bearer <code>`, geven JSON en `Cache-Control: no-store`; links worden door de frontend met de eigen origin samengesteld, niet door de API.

- `GET /api/team` met een team- of teambeheerdercode geeft `{ teamId, teamName, isAdmin }` zonder deelnemers- of startersleutel. `teamId` blijft gelijk voor beide rollen en is geschikt om browseridentiteiten per team te scheiden.
- `GET /api/central/teams` met de centrale code geeft `{ teams: [{ teamId, teamName, teamToken, adminToken }] }`. Voor Online Concepts komen de codes uit de omgeving; een ontbrekende of met de teamcode identieke beheerdercode is `null`. Voor andere teams komen de codes versleuteld uit D1.
- `POST /api/central/teams` met de centrale code en `{ name, operationId }` maakt een team en geeft `{ teamId, teamName }`. `operationId` is een door de client gegenereerde, unieke ID van 1–128 letters, cijfers, `_` of `-`. Bewaar dezelfde ID en naam bij een retry, ook na een verbroken verbinding; een hergebruikte ID met een andere naam geeft 409. Haal de links daarna op met GET.
- De bestaande `/api/round` en `/api/history` gebruiken de team- of teambeheerdercode; een centrale code is daarvoor geen teamcode. Rondeaanvragen houden de bestaande headers `X-Participant-Key` en `X-Starter-Key` aan.

## Links en rondes

- Deel de teamlink met het team. Twee aangewezen collega's bewaren de beheerlink. Bij verlies of uitlekken vervangt de projectbeheerder de bijbehorende code, deelt de nieuwe link met de juiste mensen en maakt zo de oude link ongeldig.
- Een collega start de rondes zelf, ook op vaste lunchdagen. Bij gelijkspel volgt één beslisronde tussen de gedeelde koplopers. Stemmen op plekken die nog meedoen blijven meetellen en kunnen worden gewijzigd. Een beslisronde kan alleen eindigen met één winnaar.
- De teamgeschiedenis toont alleen dagen met een uitslag. Een ronde die aan het einde van de dag geen winnaar heeft, verschijnt daar niet.

## Controleren

```sh
pnpm check
pnpm test
pnpm build
```

## Release

Pull requests draaien zonder deploymentsecrets `check`, `test` en `build`. Een push naar `main` start dezelfde controles en bouwt één frontend- en Worker-artifact. Daarna volgen testmigraties, testdeploy en een smoke-test van de gebouwde HTML, JavaScript en de ingelogde D1-API. Pas daarna wacht productie op goedkeuring. Beide deployments gebruiken dezelfde commit, migraties en build uit dezelfde workflowrun. Na de goedkeuring controleert de workflow opnieuw of die commit nog de `main`-tip is; een verouderde release stopt. Er is geen automatische productiesmoke-test.

### Eenmalig inrichten vóór de eerste release

Er wordt niets automatisch ingericht. De placeholder-ID's in `wrangler.jsonc` zijn niet voor remote gebruik. De workflow maakt lokaal een tijdelijke config uit de instellingen hieronder en weigert ontbrekende of gelijke database-ID's, afwijkende namen en onbereikbare doelen. De Workers en databases moeten al bestaan; de Worker-deployment moet opvraagbaar zijn. Stel in dezelfde Cloudflare-account twee aparte D1-databases en Workers in:

| Omgeving | Worker | D1-database | GitHub environment |
| --- | --- | --- | --- |
| Test | `lunchkiezer-test` | `lunchkiezer-test` | `test` |
| Productie | `lunchkiezer-production` | `lunchkiezer-production` | `production` |

- Maak in GitHub **vooraf** beide environments aan; GitHub kan anders bij de eerste run een onbeschermde environment aanmaken. Configureer `production` met verplichte reviewers, voorkom zelfgoedkeuring en administrator-bypass, en beperk deployments tot `main`. Controleer of het GitHub-abonnement en de repositoryzichtbaarheid deze regels ondersteunen. Beperk ook `test` tot `main` en bescherm `main` en workflowwijzigingen met verplichte review. Stel de PR-check als verplichte branch-check in. Geef uitsluitend vertrouwde beheerders rechten om workflows, environments en variabelen te wijzigen.
- Stel repositoryvariabelen `CLOUDFLARE_ACCOUNT_ID` (32 hextekens), `TEST_D1_ID` en `PRODUCTION_D1_ID` (verschillende D1-UUID's) in. Gebruik geen environmentvariabelen met dezelfde namen die deze waarden overschrijven. `TEST_ORIGIN` moet exact `https://lunchkiezer-test.<account-subdomain>.workers.dev` zijn, zonder afsluitende slash; schakel deze test-URL in. Een eigen domein als testorigin wordt niet ondersteund.
- Stel in **elk** GitHub environment een eigen secret `CLOUDFLARE_API_TOKEN` in: beperk het token tot de bedoelde account en tot de benodigde rechten voor Worker-deployments en D1-migraties/lezen. Controleer de daadwerkelijk beschikbare Cloudflare-scope en beperk resources waar mogelijk. Gebruik geen repositorysecret met die naam. Een accountbreed token kan ondanks validatie andere resources wijzigen als vertrouwde workflowcode wordt aangepast.
- Stel uitsluitend in GitHub environment `test` het secret `SMOKE_TEAM_TOKEN` in met de testwaarde van `TEAM_TOKEN`. De test controleert `GET /api/team` als Online Concepts; de bijbehorende testdatabase moet gemigreerd zijn. De token verschijnt niet in URL's of logs.
- Stel in Cloudflare per Worker afzonderlijke Worker-secrets `TEAM_TOKEN`, `ADMIN_TOKEN`, `CENTRAL_TOKEN` en `CREDENTIAL_KEY` in; gebruik geen productiesecrets in test en zet ze niet in GitHub Actions, code of logs. Volg de sleutelvereisten en back-upinstructies onder **Centraal teambeheer configureren**. Worker-secrets blijven bij een Wrangler-deploy behouden. Configureer zo nodig andere Worker-variabelen bewust: niet in de Wrangler-config opgegeven dashboard-variabelen kunnen bij deploy verdwijnen.
- Activeer op test en productie static assets en controleer bereikbaarheid en routing. `/api` en `/api/*` gaan eerst naar de Worker; overige paden serveren `dist` met SPA-fallback. De test gebruikt de workers.dev-origin van de opgegeven account. Richt productie-URL en DNS afzonderlijk in; deze workflow controleert ze niet.

### Veilig uitrollen en herstellen

De vaste workflow-concurrencygroep omvat CI tot en met productie, dus zolang een productieapproval wacht, wachten ook nieuwe testreleases. `queue: max` laat maximaal 100 runs wachten; daarboven worden runs geannuleerd. GitHub ordent op het moment van wachten, niet op commitvolgorde. Bij het starten van test en na de productieapproval stopt een run die niet meer op de huidige `main` staat. Een nieuwe push ná die controle kan nog tijdens de mutatie binnenkomen; de lopende release mag afronden. Reruns worden geweigerd: maak na herstel een nieuwe push naar `main`, zodat test en productie opnieuw samen lopen. Een volgende commit kan alle nog niet toegepaste migraties meenemen; verwijder of wijzig toegepaste migraties niet.

Gebruik geen ander deploypad naast deze workflow. Concurrency voorkomt geen externe dashboard- of CLI-deploy en is geen externe lock. Bij annulering, timeout, runneruitval of andere onduidelijke mutatie kan een Cloudflare-verzoek nog doorlopen nadat GitHub de lock vrijgeeft. **Pauzeer dan direct verdere releases en blokkeer pending runs handmatig**; dat gebeurt niet automatisch. Onderzoek vóór hervatten voor de getroffen omgeving de toegepaste én openstaande D1-migraties (`d1_migrations` en `wrangler d1 migrations list ... --remote`), Worker-versies, actieve deployment en trafficverdeling in Cloudflare. Vergelijk commit/run-metadata en wacht op voltooiing van eventuele lopende operaties. Herstel of rol alleen terug na vaststelling van de echte toestand; maak daarna een nieuwe release. Deze werkwijze garandeert geen waterdichte volgorde bij een onbekende externe operatie.

Migraties en Worker-deploy zijn geen transactie. Zorg dat migraties compatibel zijn met de nog actieve Worker (expand/migrate/contract), test ze eerst, maak een herstelplan en controleer een bruikbare D1-back-up en een afzonderlijke veilige back-up van `CREDENTIAL_KEY`. Bij een mislukte reeks kunnen eerdere migraties al toegepast zijn. Een D1-restore of oudere Worker kan gegevens verliezen of incompatibel zijn: bepaal eerst de impact en controleer na herstel database, actieve versie, traffic en app. Test het herstel vooraf; een Wrangler-back-up is geen bewezen herstelprocedure.
