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
