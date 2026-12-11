# Brillentest MAIRFM, 10-12-2026

Drie reviews naast elkaar (veiligheid, doorspelen, UX/toegankelijkheid/PWA), daarna fixen met tests.
Gedeployed via PR #118, #119 en #120 (zie onderaan).

## Opgelost

Doorspelen (belangrijkste):
- **DJ-stem die op iPhone niet start liet de muziek voorgoed op pauze staan.** `MAIRDJ.busy` bleef aan, dus watchdog en herstel deden niets meer; alleen Volgende hielp. Nu moet de stem binnen 20 s starten en mag hij max 150 s duren, anders afbreken en muziek terug. Nieuwe e2e `djVoiceHangs`: oude code blijft stil op volume 0, nieuwe code speelt door.
- Herstel (`recover`) kon twee keer tegelijk lopen (watchdog + terug naar de app) en sloeg dan een nummer over dat al weer speelde. Nu één tegelijk.
- Startjingle die hangt liet het volume op 6% staan. Nu na 20 s terug.
- Een trage 401 op een oud token gooide een net ververst token weg (extra refresh, refresh-token roteert). Nu alleen als het nog hetzelfde token is.
- Kapotte `jfm_settings`/`jfm_skips` in localStorage liet de app bij elke start crashen. Nu leeg object.

Overgangen (tweede ronde, op verzoek van Josh). Elk met een e2e die op de oude code faalde, behalve waar vermeld:
- **Nieuws/ritstart met trage pauze** (`newsSlowPause`): de pauze kwam na 8 s nog binnen, ná het hervatten. Met het scherm uit op iPhone bleef het daarna stil. Nu wacht het hervatten tot de pauze klaar is (max 15 s), en het laatste redmiddel `resume()` heeft ook een tijdsgrens.
- **Pauze in de app tijdens de DJ** (`djAppPauseDuringBreak`): "MAIR blijft daarna gepauzeerd", maar de watchdog zette de muziek 5 s later weer aan. Nu blijft hij uit.
- **Pauze vanaf het vergrendelscherm tijdens de DJ** (`djLockPauseDuringBreak`): de DJ zette de muziek na de stem toch weer aan. Nu niet.
- **Volgende precies bij het einde van een nummer** (`nextAtTrackEnd`): natuurlijke overgang en Volgende gingen allebei door, nummer B werd overgeslagen. Nu wacht Volgende de overgang af en telt die als de skip.
- **Scherm op slot tijdens het pauzeren voor de DJ** (`djHiddenDuringPause`): kon ik niet laten falen; de test raakt het moment en de muziek herstelt vanzelf. Wel een veilige extra check: na afbreken niet alsnog pauzeren. De test blijft staan als bewaking.

Veiligheid en privacy:
- `/api/bus?les=1` gaf iedereen de lestijd, dus wanneer Josh bij een vaste halte staat. Nu alleen met eigen Origin en Spotify-sessie.
- `/api/fact` had geen limiet (MusicBrainz blokkeert boven 1/s). Nu 20/min per IP.
- `/api/passenger`: sessie maken alleen met Spotify-sessie (5/uur per IP), verder 120/min per IP.
- Service worker cachete ook andere domeinen, o.a. Overpass-vakken per gereden plek. Nu alleen eigen domein.
- `.vercelignore`: `docs/`, `release-notes/`, `scripts/`, `test/`, `*.md`, `*.log`, `*.txt` en tooling stonden publiek op het domein (soak-logs met luistergedrag, overdrachten). Nu niet meer.

UX/toegankelijkheid:
- Vorige/Afspelen/Volgende hebben een naam voor de schermlezer.
- Eerste bezoek laadde de hele app twee keer (controllerchange zonder eerdere worker).
- Onboardingtekst werd dubbel voorgelezen (CSS `content` over echte tekst). "Diagnostics" heet nu "Hulp bij verbinden". Contrast van de Premium-notitie en de play-knop beter. Feature-rijen lijken niet meer op knoppen.
- Manifest: donkere splash in plaats van oranje flits, `id`, Nederlandse naam.

Tests: `npm run predeploy` groen (nieuw: `api-limits`), e2e zie hieronder.

## Josh moet zelf checken (kan ik niet zien)

1. Vercel: staat `MAIR_ALLOWED_SPOTIFY_USERS` ingevuld? Zo niet, dan kan elke Spotify-gebruiker met curl op jouw kosten Claude laten schrijven (o.a. `/api/station-picks`, 6000 tokens per keer). Zet je eigen Spotify-id erin.
2. Vercel Firewall: dekt de regel "AI-routes rate limit" ook `/api/fact`, `/api/tts`, `/api/station-picks` en `/api/passenger`?
3. Mapbox: is het token een `pk.`-token met URL-restrictie op het eigen domein?
4. Luistertest op de iPhone na deploy: DJ-break, uurnieuws, Car Mode. De e2e zegt iets over de aansturing, niet over echte iOS.

## Bewust niet gedaan (wel gevonden)

- Opstarten laadt ~127 JS-bestanden / 1 MB, ook testlab en Car Mode-prototypes. Lazy laden scheelt veel, maar raakt de laadvolgorde: eigen klus.
- AI-poort faalt open zonder allowlist. Dicht zetten in productie zou de DJ stilzetten als de lijst niet is ingevuld; eerst punt 1 hierboven.

## Ronde 2 en 3 (zelfde dag)

- #119: service worker valt bij slecht bereik na 2,5 s (pagina 4 s) terug op de cache, was 10 s per bestand. Bewust geen volledige cache-first: dan kunnen oude en nieuwe bestanden door elkaar komen als een release niet wordt opgehoogd. Verder maskable icoon, passagierspagina offline, background-guard niet dubbel laden.
- #120: tijdsgrens geldt ook voor het lezen van een antwoord (Spotify, DJ-tekst, DJ-stem); passagiersgeheim als header in plaats van in de URL.
- Ronde 4: albumhoes die niet laadt (tunnel, CDN-hik) toont nu het MAIR-logo in plaats van een leeg vlak; de hoes-link heeft een naam voor de schermlezer en geen `#`-link meer zonder nummer. Getest: netwerk 60 s weg tijdens het spelen. De app speelt door, maakt geen foutenstorm (~1,5 Spotify-call/s) en herstelt zelf. Daar hoefde niets aan.
- Testlab/simulator lui laden: niet gedaan. Ze tekenen hun kaart bij het opstarten in Diagnose; de winst (26 KB, al gecachet) weegt niet op tegen het risico.

## Autorit 10-12-2026 (melding Josh, fix 11-12)

Melding: de DJ zette de muziek op pauze maar praatte niet. Pas na een tik op Play praatte hij, en daarna bleef de muziek uit tot nog een tik. Bij de start van de rit werd niets gezegd.

- Oorzaak 1 (iOS): `play()` van de stem kwam niet terug en gaf ook geen fout, tot er getikt werd. Dat doet iOS als een andere app (Spotify) de audio had. Nu: na 4 s deze route opgeven en Web Audio proberen; lukt dat ook niet, dan muziek terug (binnen ~6 s in plaats van 20 s stilte). Web Audio probeert nu ook bij de iOS-stand `interrupted` te hervatten.
- Oorzaak 2 (mijn #118): Play tijdens een DJ-break telde als "pauze", en sinds #118 bleef de muziek daarna echt uit. Nu: staat de muziek al stil voor de DJ en klinkt de stem nog niet, dan betekent Play "ga door". De tik ontgrendelt de stem en de muziek komt daarna vanzelf terug. Pauze terwijl de DJ echt praat werkt zoals eerst.
- Ritstart: dezelfde iOS-hang liet de aankondiging na 8 s stil vallen. De fallback helpt hier ook. Let op: de aankondiging komt alleen als je in Car Mode een route start.
- Nieuwe e2e (`iosVoiceFallback`, `iosVoiceBlockedNoTap`, `iosVoiceTapPlay`): de pagina doet zich voor als iPhone en `play()` hangt tot een tik. Op de oude code falen alle drie, precies zoals in de auto.

## Autorit 11-12-2026 (tweede melding): twee stemmen door elkaar

Melding: de DJ begon niet vanzelf en praatte daarna door een andere DJ en door de muziek heen.

- Oorzaak: sinds #122 wacht een stem op de iPhone tot ~5 s op iOS. In dat gat telde hij nog niet als 'aan het woord', dus een tweede stem (nieuws, ritstart) kwam erdoor en beide speelden via Web Audio tegelijk. Gereproduceerd in e2e `voiceNoOverlap` (faalt op v230).
- Fix: één stem tegelijk op het laagste niveau (debug-tts `playBlob`): een tweede stem valt af. Web Audio telt pas als 'on air' als de klok echt loopt; staat die stil (iOS), dan wordt de bron meteen gestopt en kan hij niet later alsnog gaan praten (e2e `iosFrozenWebAudio`). Afbreken stopt nu ook een stem die nog opstart. Decoderen en volume-schalen hebben een tijdslimiet, plus een noodklep na 3 min.
- Nog open: dat iOS de stem niet zonder tik laat starten zolang Spotify de audio heeft. Mogelijke route: `navigator.audioSession.type` (alleen op een echte iPhone te testen).

## Terugdraaien

Vercel → josh-fm → Deployments → de vorige productiedeploy "Promote to Production". Of op main `git revert -m 1 <merge-commit>` van de PR die het probleem gaf.
