# Poste Italiane

The Italian postal operator. Tracked through the guest DoveQuando REST endpoint used by the
[official Poste Italiane app](https://play.google.com/store/apps/details?id=com.posteitaliane.spim). Dutch handoffs of Poste Italiane consignments stay with
[PostNL](../spring-gds/README.md). SDA parcel shapes are recognition candidates;
matching native Poste status or progress confirms them. Other postal shapes use the generic postal fallback.
Detection names Poste Italiane for the parcels, EMS, registered and tracked-letter items it
issues (`C`, `E`, `L` or `R` first, `IT` last and a valid check digit). Its tracker follows them
abroad, to delivery or back. Poste Delivery International Express codes, `ZA` or `ZC`, nine
digits and `IT`, are Poste's whatever their last digit: its tracker follows them although that digit can
fail the S10 check. Its other `IT` codes stay with the generic postal carrier, and the
low-confidence `poste-italiane-s10` rule makes recognition ask Poste Italiane first. `UB` codes,
for one, label goods for customs and are not tracked.

The adapter also takes the S10 number of mail from abroad, with a valid check digit, so the
hand-off to the destination country's post asks Poste's tracker about mail to Italy. Poste's
[page on receiving from abroad](https://web.archive.org/web/20250317115204/https://www.poste.it/prodotti/ricevere-spedizioni-da-estero.html)
says its tracker follows a tracked item from abroad by its code: a parcel once Poste takes it in
Italy, letter post from the country of origin when that post shares its leg. Complaints in the
corpus quote the tracker for such items, and the
[prior-art client's tests](https://github.com/ha-parcel-integrations/ha-poste-italiane/blob/dbf814a5c1319f77af9855abe5f014e10a829902/tests/payloads.py)
keep its reply for one from Japan. The tracker does not know every item by that number: Poste's
[barcode sheet](https://web.archive.org/web/20241105100904/https://business.poste.it/business/files/1476611371030/scheda-tecnica-prodotto-codice-a-barre-3-di-9.pdf)
gives imported registered and insured letters new codes of its own, ending in `NN`. A
hand-off that finds nothing leaves the item with the sending post. Detection never names Poste
Italiane for a number issued abroad. The sending post accepted such an item, so Poste's intake of
it is its receipt from that post and reads as transit.

## How it works

1. `direct`: one `POST https://www.poste.it/online/dovequando/DQ-REST-TRUSTED/ricercasemplice` with
   `{ codiceSpedizione, tipoRichiedente: "APP", periodoRicerca: 1 }` and `poste.it`
   `Origin`/`Referer`. No cookies, token or account. The echoed `idTracciatura` must match.
   The site's firewall reads the `User-Agent` and answers every client but a browser with an HTML
   HTTP 403, from any address, so the search names Chrome (`CHROME_USER_AGENT`).
   The envelope decides the outcome, not the HTTP status (unknown numbers answer 200):
   - `esitoRicerca` `1` or `2`: not-found. Poste's tracker answers letter post (`tipoSpedizione` `C`) it knows
     that way in about half its searches, for seconds at a time, so a search sent at once mostly gets the same
     answer. A tracking lookup searches up to twice more, three seconds apart, while an egress has a turn and its
     budget allows. Recognition searches once.
   - No `esitoRicerca`, parcel type `P` and explicit empty `listaMovimenti`: an old expired parcel, also not-found.
     Unknown and expired look identical to an anonymous caller.
   - `esitoRicerca` `3` with no movements: the parcel exists but is unscanned, so
     `pending`/`registered`, not unknown.
   - `esitoRicerca` `3` for letter post (`tipoSpedizione` `C`) at `stato` `1`, with neither a
     product nor a movement list: a code Poste does not know, so not-found. A code whose check
     digit fails answers that way.
   - HTTP 404/410 means the tracking endpoint is unavailable. The web tracker answers two
     searches after every twenty from one address with HTTP 400 and an error envelope asking
     for a CAPTCHA: a challenge, after which that address sends nothing for fifteen minutes.
     Other non-200 replies remain upstream errors.
   - The app route asks no CAPTCHA. Its firewall answers an address that searches about thirty
     times a minute with an HTML HTTP 429 for a minute or two. One egress sends at most fifteen
     searches a minute, recognition included, and rests after a 429 for the wait its
     `Retry-After` names, else two minutes. When the host offers a `datacenter` egress pool,
     searches its own address has no turn for go through the pool's egress that rested longest,
     and a search refused on one egress goes once more through another. A lookup no egress has a
     turn for fails as rate-limited without a request, with the wait and the reason
     `self_paced`, and the browser step does not run.
   - Missing or unusable history is a schema failure. Unrecognized empty envelopes remain inconclusive.
2. `trawl`, only after a challenge or the firewall's 403: the official page opens in a fresh browser context.
   TRAWL solves its reCAPTCHA checkbox/audio challenge and observes the page retrying the
   same lookup with its issued token. The final response must name the whole requested
   identifier and passes through the same history parser. An unsolved or rejected challenge
   remains a failure, allowing enabled providers to recover. While TRAWL's audio pause is on,
   the page is not opened: it would show the same challenge. HTTP recognition uses only `direct`.
   Both steps share the caller's budget; browser recovery needs at least eight seconds left.
   A browser read TRAWL gives up for lack of time fails as `budget`, not as the service's HTTP 500.
   If the widget disappears while its verified lookup is in flight, capture waits for that
   request within the same deadline. A later failed request cannot leave an earlier answer
   looking complete.

## Notes

- `catalog.tracking.refresh` asks a number at most every 30 minutes, every 10 while it is out for
  delivery, and 60 minutes after a failed lookup: a few hundred parcels stay within one egress's
  fifteen searches a minute.
- SDA delivery services use [Poste's shipment search](https://business.cert.poste.it/business/files/1476520760931/poste-delivery-business-express-standard-scheda-prodotto.pdf).
  Its [official request builder](https://www.poste.it/cerca-app/js/module/forms-ricerche-directive.js)
  submits the complete code. Detection and adapter eligibility share the catalog rules;
  neither a matching shape nor an expired reply confirms issuance.
- Aggregators name SDA's parcels "SDA", "Italy SDA" or "SDA Express Courier". Those names are
  aliases, so a provider's naming points to Poste's tracker, which still has to know the number.
  Nexive, a private post that merged into Poste Italiane, is an alias too.
- Poste relays the scans the destination post makes of an item Poste sent, and names only that
  country as their place, in Italian (`GRAN BRETAGNA`). The adapter keeps the country as the
  row's place and as the item's destination, so the hand-off asks that country's post. Mail
  from abroad names the country it came from there, which gives no destination.
- Poste's own scans are instants. Its catalog clock is Rome's for the providers: Ship24 relays
  SDA's distribution-center scans as wall clocks without an offset, and they read on that clock
  as the same moments Poste's own copies give. So does its notice of the sender's data, "Order
  information received. We're expecting your parcel to arrive with us.", which lines from China
  copy without a zone while the parcel is still there ([relay.ts](relay.ts)).
- [SDA's site](https://www.sda.it/) says its courier services moved to Poste Italiane, so a
  link on sda.it names Poste, and its old shipment links carry the waybill as
  `tracing.letteraVettura`. DHL's country page names SDA as its partner in Italy, but
  [DHL](../dhl/README.md) proposes its parcels to no one there until a scan links the partner.
- Partners abroad hand Poste Italiane parcels under a DHL Parcel Connect plate, `JJD` and
  twenty-one digits, and link to Poste's tracker with it, as PPL does. The adapter takes those
  plates for that hand-off. DHL issues them, so no detection rule names Poste for them.
- Senders abroad follow a parcel for Poste Italiane under a sixteen-character label: three
  letters, then Poste's own `UW` or `5P` code. Vinted Go's parcels for Italy and AliExpress's
  through Cainiao carry `RTZ`, `FMP` or `APT` there. Poste's tracker does not know the label and
  follows the code alone, as Poste Delivery Business Standard or Crono Economy, from the day it
  takes the parcel. So a hand-off from such a label asks Poste about its last thirteen characters
  (`posteItalianeLabelCode`), whoever the sender is and whether or not it names Italy. Detection
  leaves the label with the sender, which holds the scans from before Italy.
- Poste Delivery Business Internazionale Plus codes start with `8UW`, as `1UW` and `3UW` codes
  do for Poste's other parcels. Poste's tracker follows them.
- Crono Express codes are `1P`, two digits, a letter and eight digits, the form of the `5P`
  codes. Poste's tracker follows them and names the product Crono Express.
- AliExpress parcels to Italy can carry a `5P` code before Poste has them. Aggregators then name
  SENGI Express, Poste's line from China, beside Cainiao. Its keyless tracker, a POST of
  `{"trackingNumberList": [number], "type": 1}` to `https://portal.sengiexpress.com/api-v2/tracking/web`,
  answers with the line's channel (`PI`) and its rows up to the hand-over to the last mile, which
  [AliExpress / Cainiao](../aliexpress/README.md) also gives as the earlier leg, and with an
  empty object for a number it does not know. The line also gives parcels SDA `C` waybills
  (`1C`, `3C` or `9C`, four digits, a letter and six digits) before SDA has them. While Poste
  answers not found for a `5P` code or such a waybill, tracking asks that tracker with what is
  left of the budget, fifteen seconds at most, and its
  rows stand for Poste's answer only when all of them are on the line to Poste. Any other
  answer, or none, leaves Poste's not found. Recognition reads Poste alone. Those rows carry
  SENGI's codes, which Poste's own rows never do, and take SENGI's map.
  [Sengi Express](../sengi-express/README.md) reads the tracker for the parcels filed under Sengi.
- Poste Italiane also prints its codes inside an ISO 15459 plate: `J`, the UPU's issuing-agency
  code `J`, Poste's UPU operator code `ITA` and the thirteen-character code. Poste's tracker
  follows the whole plate and echoes it, so `poste-italiane-plate` claims it at high confidence.
  Aggregators can read the `JJ` as DHL's.
- Parcels booked online through Poste Delivery Web, Poste Delivery Web Express and MyPoste carry
  two letters and eleven digits. Poste's FAQ gives `JG` and `EG` examples, and complaints and the
  communications regulator quote `EF`, `GF`, `JF` and `LF` codes. Poste's tracker names `JF`
  parcels Promo Pacco and follows `GF` parcels from their acceptance at a post office. La Poste's
  thirteen characters share the shape but no corpus number uses these prefixes, so detection
  claims them for Poste Italiane.
- Poste Deliverybox Express boxes carry `X`, a letter, nine digits and `IT`, and their ninth digit
  is no S10 check digit. The shape only suggests Poste Italiane (`poste-italiane-deliverybox`) and
  leaves out the X prefixes Chronopost uses.
- Posta1 letters carry `2IVC` and ten characters.
- Postapriority Internazionale letters and small packets, sent abroad with a label from the post
  office or one the sender bought, carry `5IVC` or `5IUP` and ten digits
  (`poste-italiane-postapriority-international`). Poste's tracker shows them in process and says
  no more than [when they reach its international exchange centre](https://www.poste.it/lettera/posta-prioritaria-internazionale).
  Delivery abroad is not in it.
- PROMOPACCO PLUS parcels carry `F`, three digits, `C` or `D` and eight digits. Poste's tracker
  follows both under that product and no other carrier prints the shape, so detection names
  Poste Italiane (`poste-italiane-promopacco`).
- Codes of `D`, five digits, a letter and six digits are Poste's too: its tracker follows
  them, for ROAD EUROPE shipments for instance. No public sample is known, so the shape only
  suggests Poste Italiane (`poste-italiane-d`) and recognition asks it.
- SDA's 13-character codes with a digit before the `C` start with `3`, as complaints quote
  them, with `1`, which Poste's tracker follows for Crono Express parcels, or with `9`, which it
  follows for CRONO PLUS parcels arriving from Cainiao. No public sample starts with `1` or `9`.
- Registered mail (Raccomandata, Raccomandata 1, A.R. and judicial documents) carries eleven
  digits and a check digit, printed after a dash or a space. Poste's
  [barcode specification](https://business.poste.it/business/files/1473808025319/raccomandatagiudiziaria-codice-a-barre.pdf)
  defines the check: eleven times the sum of the digits in even places, plus the sum of those
  in odd places, gives a number whose digit sum mod 10 is the last digit. Every public number
  passes it. The leading digits vary with the product and the sender, so the low-confidence
  rule `poste-italiane-registered` takes any twelve digits whose check holds. FedEx, BRT and
  other carriers take twelve digits too, so the shape only suggests Poste Italiane and
  recognition asks it.
- Envelope `stato` `5` forces `delivered` whatever the movement wording says: a delivered
  parcel sometimes carries a truncated last line. A parcel sent back ends with its delivery
  to the sender; that delivery carries the return flag (`flagRitorno`) and reads as
  `returned`, and the movements before it on the way back as an exception. Without
  per-movement flags, the envelope flag and an earlier return scan decide.
- A return scan or a movement with the return flag after the newest delivery outranks it,
  whatever `stato` says: a parcel left at a pickup point and not collected goes back to the
  sender.
- Stages come from Italian `statoLavorazione` wording. Both the typographic and the ASCII
  apostrophe are accepted (`e' stata consegnata` appears live). Unmapped wording gets no
  stage rather than a regex catch-all guess; the sync records it for review.
- Registered mail words a movement as the end of a sentence, such as "da un nostro operatore
  presso l'Ufficio Postale" or "in data". The official page heads it with its `box`'s
  milestone (2 Presa in carico, 3 In transito, 4 In consegna, 5 Consegnata, 6 In restituzione
  al mittente) and prints the date after it. The adapter writes the label and the rest without
  the trailing "in data", since the scan's time carries the date: "Presa in carico da un nostro
  operatore presso l'Ufficio Postale", "In consegna", "Consegnata con successo". The stage
  follows the sentence, so box 4's "in data" is out for delivery. A movement stored as the bare
  fragment takes the sentence in place (`identity.ts`).
- A failed round that names the day the next one starts from is a failed attempt, not that
  coming round.
- "La spedizione è stata presa in carico presso il Punto Poste" (or "Punto Poste-Locker") is
  the sender's drop-off there, so it reads as `accepted`. After a pickup notice, the same
  wording is the courier taking back a parcel left uncollected at that Punto Poste, which
  goes back to the sender, so it is an exception.
- A change to the delivery instructions ("cambio disposizioni di consegna") comes before or
  during a round, after a failed one or before any: it is a notice that keeps the stage of the
  scan before it.
- A parcel held for the sender's instructions ("la spedizione è in attesa di istruzioni da parte
  del mittente", after a refusal for instance) is an exception: only the sender's word sends it
  out again or back.
- Customs release wording maps to `in_transit`.
- Poste's [legend of its states](https://www.poste.it/cerca/views/risultati-spedizioni.html) gives the
  meaning of the page's own words. "Resa al mittente" there is a parcel Poste could not deliver, which
  it goes on following or does not give back, so it starts the return and is not its end.
- A provider's copy has no return flag. Its scans after "in restituzione al mittente" or "Resa al
  mittente" read as the way back (`returnTrip`), so the delivery that ends it is the sender's.
- A post-office scan names its office, which becomes the event location with the office's town,
  province and postcode: `ROMA 99, ROMA (RM), 00100, IT`. A movement without a town field, as a
  Punto Poste's, ends its address in the town. An office called after its town is told once. Other scans keep `luogo` only when it
  is a town and province, such as `PESCARA (PE)`, a delivery "dalla sede operativa di" that town,
  or a point's address, whose town, province and postcode it ends in. The location adds the
  country, `PESCARA (PE), IT`, because many provinces share a country's code and a final code
  reads as the country. Any other `luogo`, such as a street named with its province, is dropped.
- A parcel ready for collection names the post office, Punto Poste or Kipoint that holds it in
  that scan's `luogo`, on one line; registered mail also gives its fields one by one. It is read
  as `pickup_point`, the name before the last word that opens a street; without it, the
  envelope's `ufficioGiacenza` is. The universal providers pass the same line on as the scan's
  place, where [point.ts](point.ts) reads it. A delivery that names the same place keeps it: the parcel was
  collected there. While it waits, that scan also gives the point's opening hours (`pickup_hours`), a
  day in each field or the week in one line. They are those of the office the scan names in
  `denominazioneUfficio`, so they are kept only when `luogo` names the same one. An office without
  hours reads closed on all seven days, and a line without weekdays says nothing about any: neither
  gives hours.
- "Sono in corso delle verifiche, la spedizione al momento non può essere consegnata" holds the
  parcel for checks before any round, so it is an exception and not a failed attempt.
- `tipoProdotto` names the product, such as Poste Delivery Standard. Letter-post items echo
  their own number there, which is not kept.
- `oneri` lists what an import owes, in euro cents, as `import_charges`: customs duty and VAT,
  the postal fee on delivery and its lower online price. `statoOneri` `PAGATO`, or
  `PAGATO_ONLINE`, marks them paid.
  `FINESTRA_PAGAMENTO_CHIUSA` says the online window shut: the online price is left out, as
  what is left is paid on delivery. Every code stays in `status_code`.
- `dataPrevistaConsegna` is Italian prose ("Consegna prevista entro Venerdì 2 Gennaio 2026"),
  reduced to a calendar day and cleared once delivered or waiting to be collected. Unparsable text yields no estimate.
  A delay takes the day's place ("La consegna ha subìto un ritardo. …") and withdraws the
  estimate (`expected_delivery_withdrawn`).
  The day is a deadline ("entro"): once the parcel is out for delivery, it is due on the
  round's day on Italy's clock, which replaces it.
- `dataOra` is epoch milliseconds, right for the scans Poste makes. It takes the wall clock of a
  foreign post's scan for Rome's, so Royal Mail's of 15:43 in London comes as 14:43 UTC. For a UPU
  number, a scan placed in a country with one clock of its own is read on that clock. "In transito
  all'estero" names no country and keeps Poste's instant, as does an international express number,
  which couriers carry abroad.
- A local helper renders the epoch with milliseconds (`.000Z`) because those strings are persisted
  and `core/time`'s `epochMillisTime` would drop them.
- At most 20 events are returned, newest first. Movements come oldest first, so of two
  sharing an instant the later one is newer.
- The envelope's addressee (`destinatario`) and their address (`indirizzoDestinatario`) are
  read as Poste writes them, and on a delivery who signed (`firmaDestinatario`). A guest's reply
  leaves them out, as it does the sender (`mittente`) and the weight (`peso`).
- Browser recovery captures the tracking API, without rendered recipient details or verification
  tokens. It needs the Poste Italiane helper in the optional TRAWL image.

`POSTE_ITALIANE_BROWSER_WS_ENDPOINT` optionally adds a fresh private Playwright browser
session after the existing recovery path is challenged by a CAPTCHA, which goes by the address; the
firewall's 403 does not, and never opens it. It opens the current guest tracker
and accepts only the whole-number-bound API reply, under the original lookup deadline.
This path solves no interactive CAPTCHA and retains no browser state between lookups.
HTTP recognition and the direct-search pacing remain unchanged. Keep the endpoint private.

## Limitations

- Day-resolution estimate only.
- Browser recovery needs Google to serve its audio challenge. While Google shows the browser
  service's address its automated-traffic page instead, the step fails at once and only the
  providers can recover a challenged lookup.
- Poste's tracker also answers those codes with other digits before the `C`. No parcel shows
  one yet, so neither detection nor the adapter takes them.

## Testing

`npm run test:carriers:live -- carriers/poste-italiane`. The unknown-number
check needs no env vars; set `POSTE_ITALIANE_DELIVERED_TRACKING_NUMBER` to also check a real
delivered parcel, and `POSTE_ITALIANE_TRACKING_NUMBER` for a real parcel in any state.
