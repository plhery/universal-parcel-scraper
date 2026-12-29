# DPD France

DPD France (formerly Exapaq), French last mile only. Tracked by parsing the
server-rendered recipient trace page. DPD Switzerland is a different protocol
in [`dpd`](../dpd/README.md).

## How it works

1. `trawl`: with a browser service (`FLARESOLVERR_URL`), its `scrape` API
   (`skipHttp`, `maxTier: 3`) loads `https://trace.dpd.fr/fr/trace/{number}`. Once
   Cloudflare has refused the service, the next read gets 12 s, and after three refusals
   in a row lookups go straight to `group` for half an hour
   ([PageRest](../../core/runner/pageRest.ts)).
2. `direct`: without one, a GET of the same page with a browser-like
   `User-Agent`, 20 s timeout. A 403 with `cf-mitigated: challenge` or a "Just
   a moment" page is a Cloudflare challenge, which says "configure
   FLARESOLVERR_URL".
3. `retry`: that GET once more after a network failure or timeout. Until
   then `direct` gets at most half of the time left, so a GET that hangs
   leaves time for it.
4. `group`: when the page does not answer (a challenge the browser service does not
   pass, a network failure), DPD's group guest service, which no challenge guards,
   gives the current state of a fourteen-digit number. See "The group's stand-in".

The first three return HTML for the same parser. "Numéro de colis inconnu" (or "pas
en mesure de retrouver") with no parcel number on the page is not-found. Other
non-2xx statuses are indeterminate.

Rows are worded in English for a reader of English. The adapter reads the French
page, which the map reads, and words each row whose French is in
[language.ts](language.ts) with DPD France's own sentence from its English page
(`/en/trace/{number}`), taken for public numbers row by row at the same date and
clock. The page's other language paths show no rows, so a reader of another
language keeps the French. The status map and the identity policy read a worded
row as its French, so a row read in two languages keeps one row. A sentence the
page writes twice in one row is shown once, and the word "Date", which its template
leaves in place of the planned day, is left out.

### The group's stand-in

The group service gives each milestone once, with its newest date and without a place,
where the page lists every scan with its depot. Its milestones carry the page's own
scans to the second: the page shows a row of the same step in the same minute. Given
beside the page's rows, they would double or replace them, so the adapter gives the
newest one alone, `summary_only`, dated to the page's minute, and universal providers
are still asked for the history. It is worded as the page words that row, or for a
reader of English with DPD's label; a parcel ready for collection, a missed round and
a return keep DPD's label, since the page words each in several ways. A parcel the
group service does not hold leaves the page's failure: the page can hold it. Browser
recognition reads the page alone.

## Notes

- Detection: `250` + 12 digits selects DPD France. Other numbers starting with
  0 or 1 (12–15 digits) are suggestions; 14-digit numbers from the ex-Exapaq
  depots 10xx list DPD France first (DPD's published depot table and the
  published integration example), without selecting it.
- HTTP recognition never reads the trace page: Cloudflare challenges every plain
  GET of it. It asks DPD's group guest service, through Belgium's unit as
  [DPD Ireland](../dpd-ie/README.md) does, about fourteen digits. The service names the
  business unit that sent a parcel as `shipmentBUCode`: Germany's own parcels carry `001`, the
  Netherlands' `010`, Belgium's `034` and DPD France's `038`. A parcel filed under `038` is DPD
  France's wherever DPD places it. Another unit's number, the one a parcel sent to France from
  abroad keeps, is claimed once the service places the parcel at a French delivery depot or past
  it; before the depot, the service's country can be the sender's, so the answer is
  inconclusive. The trace page tracks the parcel by that number.
- The group service holds the ex-Exapaq depots' fourteen digits too, but the trace page can
  hold a parcel the group's does not, so a miss there is inconclusive rather than not found.
  Of the DPD networks, recognition asks DPD France alone about those numbers, since the others
  would ask the same service.
- The opt-in browser phase asks the trace page through the browser service about
  the ex-Exapaq depots' fourteen digits HTTP recognition leaves inconclusive and the
  sixteen-digit labels, which the group service need not hold. It does not
  ask about every run of digits the rules suggest, which are more often other
  carriers'. The trace page's dated rows for the requested number confirm it.
- Labels print the `250` number with a GS1 check digit as a sixteenth digit, and
  links often carry that form. When the check digit matches, detection lists DPD
  France first and the adapter looks the parcel up by its fifteen digits. The
  trace page shows those, or for some parcels the label form, which the adapter
  reads as the same number. Other sixteen-digit numbers are refused.
- Labels print DPD's fourteen-digit parcel numbers with a check character after
  them, most often a letter. When the letter matches, detection suggests DPD
  France for numbers led by 0 or 1 and the adapter looks the parcel up by the
  fourteen digits; a wrong letter is a typo. Fifteen digits stay as typed: DPD
  France has fifteen-digit numbers of its own, and the trace page takes the
  check digit too.
- DPD France also tracks eighteen-digit numbers beginning `1660`; universal
  providers read their history from it, and the adapter takes them. Detection
  does not offer DPD France for them, as other carriers' numbers share the length.
- With a browser service the plain GET is skipped: Cloudflare challenged every
  one, from a server and from a home connection alike, so it only added a
  failure before each browser lookup. Without one it is the only way to ask.
- One page can show an outbound parcel (`#infos1`, `tr.tabTraceColisAller`) and
  its return (`#infos2`, `tr.tabTraceColisRetour`). The requested number picks
  the leg; the other leg's rows are never read. A page without the requested
  number is a `SchemaError`, except when tracking another DPD unit's number for
  a parcel DPD France delivers: the page binds that number to its outbound tab
  (`#btnOngletAller[data-colis]`) and shows the parcel's `250` number, which the
  result names as `canonical_tracking_number`. Its rows are the same scans a
  universal provider relays for the other number. Browser recognition does not
  take such a page, since it claims the number itself.
- No status codes, only French prose, compared lowercase without accents or
  punctuation (DPD varies them between rows; a spacing accent such as
  "l´expéditeur" counts as an apostrophe). Earlier trace pages used shorter rows
  ("Colis livré", "Colis en livraison", "Colis en agence DPD France"); both
  styles are mapped.
- Rule order matters: returns, then incidents, then delivery. "votre colis sera
  retourné à l'expéditeur" would otherwise match a delivery rule, and "nous
  avons reçu une réclamation" would look like movement.
- "Votre colis sera retourné à l'expéditeur" starts the return, an `exception`. The rows after it are the
  way back once the parcel is scanned at another depot than the one that returns it: movements and
  rounds read `exception` and the delivery that ends them `returned`, with the wordings of any other
  parcel. A parcel DPD sends on in the same minute or
  later ("Votre colis a été réorienté et poursuit son acheminement", a new booking, address, appointment or
  instruction) goes to a recipient after all, as does one its returning depot delivers or hands over: their
  rows keep their stages.
- "retard" maps to `failed_attempt`, as does a round that did not deliver ("Nous n'avons pas pu
  livrer votre colis", "Votre livraison n'a pas pu être réalisée ce jour, elle est reprogrammée au
  prochain jour ouvré"); "réclamation" and "enquête est ouverte" to `exception`. A delay on the way
  announced before any round ("Votre livraison risque d'être reportée d'un jour ouvré à cause d'un
  retard d'acheminement") is `in_transit`: no delivery was tried.
- The notice that the recipient was told of the acceptance ("Le destinataire est informé par SMS
  de la prise en charge…") can come hours after a sort centre's scan, so it keeps the stage of the
  scan before it (`stage_source: 'none'`) and gives no result status; the acceptance's own row is
  `accepted`, and so is the driver's collection from the sender ("… pris en charge par notre
  livreur"), scanned beside it at the same instant. The round's own wording is "Le chauffeur a pris
  en charge…". The same-day delivery notice follows the round's scan and stays `out_for_delivery`.
  The notice of the delivery's current step ("… de l'étape actuelle de sa livraison") names no
  step, so it also keeps the stage of the scan before it, as does the notice asking the recipient
  to book the delivery again ("… de la nécessité de reprogrammer sa livraison"), which follows the
  round that did not deliver. The notice that the delivery is put off ("… du report de sa
  livraison") comes during the round, before the round's own failed attempt, so it keeps the stage of
  the scan before it too.
- A round that found the recipient absent and left the parcel at a Pickup point ("Le destinataire
  était absent lors du passage de notre livreur, nous avons déposé votre colis en point Pickup")
  reads `failed_attempt`; the Pickup point's own row follows. The notices that the parcel waits
  there ("… avisé par SMS de la disponibilité de son colis dans le relais Pickup", which DPD spells
  "disponibilté", and "… ne peut être avisé … car l'envoi de l'e-mail ou SMS a échoué") read
  `ready_for_pickup`, and keep a delivery that came before them: DPD can send one an hour after the
  recipient collected the parcel. So does the driver's drop there ("Votre colis est livré en relais Pickup"),
  minutes before the row saying the parcel waits there: the recipient's collection is the delivery
  ("Votre colis est livré . Colis retiré sur présentation du QR code").
- A staged newest row, a notice included, gives the result's `current_stage`: the result status
  says `out_for_delivery` for a parcel waiting at a Pickup point too.
- Unrecognized wording keeps the row with no `stage`; the result status comes from the newest
  recognized row, and `current_stage` from the newest staged row unless that is a delivery or a
  return, which the newer row may have undone. Read by the status alone, a refusal or a hold, an
  exception, would be a failed attempt. `statusMap` in [status.ts](status.ts) answers the app's
  review queue by the same wording.
- The fourth cell is the depot or sorting centre. The delivered row puts "Livré au
  destinataire" there, which is no place, so that row has no location. A Pickup point's
  row ends its "Relais Pickup" with a "Voir les détails >" link, which is left out. The link opens
  the relay tab, which gives `pickup_point`: the relay's name, its street, and its postcode and town,
  without its "P" id, until a later row shows the parcel left it. The page gives no opening hours: while the
  parcel waits, La Poste's public locator, which lists the same Pickup network, is searched for that
  address ([locator.ts](../la-poste/locator.ts)). The one place there with the same name, street and postcode gives
  `pickup_hours`; the street is compared without its number when DPD leaves that out. The app's
  scan-identity policy lets the row stored with it keep its identity, provided its
  instant, wording and known stage agree.
- The depot tab names the delivering depot ("Etablissement 067") and carries its map marker.
  Rows naming the same depot number ("Agence DPD de Strasbourg (67)") get that marker as
  their `point`: the depot is in Bischheim, 6 km from Strasbourg's centre. Other depots
  have no point. While the parcel waits at the depot ("disponible au retrait dans votre
  agence DPD"), the tab's name, street and town are its `pickup_point`.
- Rows print naive `dd/MM/yyyy` + `HH:mm` in two cells, read in Europe/Paris.
  The planned delivery date is a calendar day, dropped once delivered or in
  exception. When the newest recognized row is the recipient's booking of a new
  day ("… a programmé une nouvelle livraison à son adresse pour le 09.03.2026"),
  that day is the expected delivery, and the row is `in_transit`. When it is a delivery
  put off by a working day ("La livraison de votre colis est reportée d'un jour ouvré à
  cause d'une erreur d'acheminement"), which DPD posts on the day it planned, the expected
  delivery is the next weekday that is no holiday in France, or a later day already booked or
  given; DPD names no new day. A round that says the next one comes "au prochain
  jour ouvré" gives the next weekday the same way. The notice of the planned day ("La livraison
  de votre colis est programmée au 09.03.2026") gives its day until a newer row.
  `delivered_at` is the newest delivery row of a delivered parcel.
- "Poids du colis" in the details block, when the page lists it, is the weight.

## Rejected approaches

- A JSON feed behind the page: there is none; the timeline exists only as
  markup.
- The myDPD app (`com.dpdgroup.chatbot.lemny.prod`): its guest lookup is the DPD
  Group service the [`dpd`](../dpd/README.md) adapter already reads,
  `POST https://www.dpdgroup.com/concept/webservice/v10/parcels/details/{number}`
  with a `businessUnit`. The app lists `DPD-FR` among its business units but
  sends French parcels to the website, and Cloudflare blocks the call for that
  unit. Under another unit it answers for French parcels, but without a postcode it
  returns less than the trace page, so it only stands in for it.

## Limitations

- DPD France's site terms restrict unapproved automated access. Treat this as
  experimental; a contracted API is the long-term fix.
- Customer reference, delivery address and proof-of-delivery blocks are not
  read: the parser visits only timeline rows, labelled detail rows, the relay tab and
  the depot tab.

## Testing

`npm run test:carriers:live -- testing/browserProtectedCarriers.live.test.ts`
runs without a browser service, so it accepts either a clean not-found or the
challenge error.
