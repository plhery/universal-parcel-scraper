# La Poste / Colissimo

La Poste's unified tracking feed. It serves Colissimo, tracked mail and
[Delivengo](../delivengo/README.md), whose folder points `tracking.adapter` here.
The feed also answers Chronopost identifiers, but can omit international partner
scans and references without indicating incomplete history.
[Chronopost](../chronopost/README.md) therefore uses its own direct adapter.

Numeric tracked-mail identifiers reach the same feed without truncation or
conversion to a parcel number. Their detection rules live in `carrier.json`;
generic numeric lengths alone do not identify La Poste. A thirteen-character
Colissimo, tracked or registered letter number ends in a GS1 key over the ten
digits after its two-character product code, and a Smart Data number's optional
15th character is DPD's ISO 7064 MOD 37,36 key. La Poste is
selected only when that key matches; otherwise it stays a suggestion. The product code
holds a letter: the feed refuses an all-digit thirteen-character number as non-postal, so
detection does not suggest La Poste for one. China Post's `ZS`,
`ZC` and `ZA` numbers share the length but carry no key, and no La Poste number is known
with those prefixes, so its rules leave them to China Post.

The long barcode on a Colissimo label holds the postcode, the parcel number without its key, a service and
a country, as [Colissimo's label note](https://www.colissimo.entreprise.laposte.fr/sites/default/files/2021-03/note-format-GeoLabel-national_2.1_ELA.pdf)
sets out. The feed knows only the parcel number, so its characters read as that number with its key, in
the adapter too: a barcode kept whole is asked as its parcel number.

Printed control suffixes are preserved in requests and checked against the
returned shipment identity. A Smart Data number typed without its optional
check character comes back under the full fifteen characters; that identity is
accepted only when the character matches, and becomes `canonical_tracking_number`. La Poste's
[Smart Data guide](https://www.espacetechniqueetqualite.laposte.fr/system/files/public/FICHE%20PRATIQUE_Utilisation%20des%20num%C3%A9ros%20de%20suivi%20SD_Lettre%20suivie.pdf)
describes their use; a suffix alone does not identify the carrier. Nor does the FR of a postal
number: the letters [Chronopost](../chronopost/README.md) answers for are Chronopost's, and
`la-poste-3` leaves them out.

A Colissimo DPD or SEUR delivers abroad has their fourteen-digit number too, and that number holds
La Poste's: a depot starting with `115` or `117`, then 59 for a `CW` number or 68 for a `CB` one,
then its eight digits. Asked under DPD's number, the feed answers some of these parcels and has no
record of others it knows, so the adapter works out La Poste's number, asks for that and reports it
as `canonical_tracking_number`. The answer counts only when it names the number asked as its
partner's; otherwise the number is DPD's alone, a not-found here. The rule only suggests La Poste,
and recognition asks it beside DPD: when both know the number the parcel is La Poste's, which
followed it from its sender on ([origins.ts](../../core/catalog/origins.ts)).

## How it works

1. `direct`: one keyless GET of
   `https://www.laposte.fr/ssu/sun/back/suivi-unifie/{number}?lang=fr`, the feed
   the public tracker calls, with the tracker page as `Referer`.
2. `retry`: the same request, up to three times after an HTTP 403, and once
   after a network failure or timeout, only while the original 15-second
   deadline has time left. Until that network retry is spent, an attempt gets
   at most half of the time left and at most four seconds, so a request that
   hangs leaves time for it: La Poste answers within a second or two, and a new
   request answers where one still open after four seconds has hung. The
   retries share the rest, so they never extend the lookup.

While the parcel waits at a post office, relay or locker, the step that read the
feed then asks La Poste's locator for that point,
`https://localiser.laposte.fr/{idPoint}`, the page the tracker links to. It gets
at most three seconds and half of the time left; any failure leaves the point's
name alone. The page is large, so a tracker remembers the points it has read and
asks for one again after half a day, for its hours.

For an import whose duties are still to pay, the same step asks the keyless call behind
La Poste's payment page, `https://www.laposte.fr/d21/api/v1/customs/{number}`, under the
same limits. The feed gives those charges as one amount (`customTax`) with La Poste's own fee
inside; that page splits them into duty and VAT, the fee at the door and what paying online
takes off it, and they become `import_charges` when they add up to its total. The recipient's
name and address it shows beside them are read too, and the address's country is the destination
when the feed names none. It refuses a parcel whose duties are paid
(`customPaid`): those are only marked paid. While the page still takes the payment, its link in the
feed (`customsURL`) is their `payment_url`.

The feed answers with an array; only the entry whose `shipment.idShip` equals
the requested number is read. `returnCode` 104 is the only positive not-found;
any other non-zero code is inconclusive, so the router can fall back to a
universal provider. A number outside La Poste's formats gets HTTP 400 with
`returnCode` 412 ("numéro non postal") instead, and one with a wrong check digit
HTTP 400 with `returnCode` 101 ("Clé de contrôle invalide"). An international
number of the U series (UA to UZ), whatever its country, gets HTTP 400 with
`returnCode` 400 ("Le numéro que vous avez saisi n'est pas valide"): La Poste
does not track that series. All three are invalid input, so recognition and
hand-offs read them as unknown rather than as a transport failure. Any other
400 stays an HTTP failure: the U series' refusal comes with a technical message
("unable to fetch tracking data from SI") that a failure behind the feed could
share.

Scans are worded in the reader's language for a reader of English or German, the feed's other
languages; it refuses Spanish, Italian, Dutch and Portuguese with HTTP 400. The adapter asks in
French, which the map reads, and words each scan whose French is in
[language.ts](language.ts) under its event code with La Poste's own sentence, taken from the feed's
replies for public numbers in each language. Left in French: the Colissimo pickup notice, whose
English and German give a shop 14 days where the French gives 8, the German delivery of a
parcel and into its letterbox, which La Poste's German words as a delivery under way, and a parcel
travelling on inside its destination country, which La Poste's German, and its English under `ET3`,
word as still on its way there. The status map reads a worded scan as its French, and a scan keeps
its identity by its instant and code.

## Notes

- The 403 is usually La Poste's "Site indisponible - Incident en cours" page.
  Despite the wording it is a one-request edge hiccup, not maintenance: the next
  lookup succeeds, and it is most likely on the first request after a quiet
  period. Treating it as maintenance and skipping retries sent roughly ten
  times more lookups to the router, each benching the adapter for an hour. A real
  incident still fails all four attempts within seconds.
- Only a 403 and a failure to reach La Poste are retried. A 429, a not-found or
  a malformed payload won't be fixed by an instant repeat. A hang gets one more
  try rather than the whole budget.
- The retries are three separate runner steps with the id `retry`, not a loop,
  so each rejection keeps its own diagnostics and the `attempts` label on
  `carrier_lookup_total` shows which retry served the lookup. `steps` lists
  tiers (`direct`, `retry`), not attempts.
- The deadline check lives in the `recovers` predicate. An exhausted lookup
  still throws the provider's `UpstreamHttpError` (403), not a
  `BudgetExceededError`.
- Status precedence: incident wording, then event `code`, then `group`, then
  wording. La Poste keeps a failed delivery inside its original group
  ("Incident : livraison impossible" arrives with code `DR1`, meaning
  registered).
- `DISTOU`/`MD1` ("sur son site de distribution. Nous le préparons pour le mettre en
  livraison") is out for delivery. On a parcel it is the sort into the morning's round: La
  Poste's own timeline shows it as step 4, "Colis en cours de livraison",
  the arrival at the delivery site being step 3. The delivery, a failed attempt or the pickup
  point's scan follows the same day, or `MD1` again the next day when the round left the parcel
  behind; La Poste sends no other round scan.
- A parcel first scanned on La Poste's platforms right after the sender's announcement, by
  `ET1` ("en transit sur nos plateformes logistiques"), has no scan taking it in charge (`PC1`).
  La Poste's progress bar can date its first step, "pris en charge", between the two: that step
  is then the acceptance, and the platform's scan a step on the way, as the bar shows it.
  Without such a date the parcel was handed over at the platform, and that scan is the
  acceptance.
- `PC1` after a scan that moved the parcel or took it in charge, such as "trié sur sa plateforme
  de départ" a few seconds after the platform's `ET1`, is another pass through the departure
  platform, so it stays in transit: a parcel sorted there again each evening would otherwise
  step back to accepted each time.
- La Poste can list a scan twice at one instant and place under one code, worded for a parcel
  and for a Colissimo ("Votre colis est…", "Votre Colissimo est…"): the first listed is the scan.
- `PB1` is a delivery that could not happen that day. Parcels word it as a
  coming delivery round, so the code makes it a failed attempt. Under the same code, an address
  La Poste finds incomplete or wrong is an exception, and a day lost "en raison d'une situation
  indépendante de notre volonté" is La Poste's own delay, in transit.
- `ACHIECA` is La Poste correcting its own route: an address it finds incomplete or wrong, or
  "une erreur s'est produite dans l'acheminement", a parcel sent the wrong way. Both are an
  exception; the next scan on the platforms is in transit again.
- The codes no public parcel has shown yet follow La Poste's
  [list of its event codes](https://github.com/astrepid/okapi-tracking-api/blob/master/src/main/java/com/astrepid/okapi/tracking/OTEventCode.java),
  copied there from its tracking API: `DO3` held by customs, `ND1` undeliverable, `ET4` a transit
  country, `DI0` a bulk delivery and `DI3` a delay. For the others La Poste's sentences decide.
- `AG1` means ready for pickup whatever its group or sentence. `DO1` is customs
  entry, `DO2` the release and `RE1` the decision to return the item. A release
  under `AARTAXDOU` leaves the duties and taxes to the recipient, so it sets
  `recipient_action` to `duties`. Duties paid
  at the door (`DESPAY`) follow the delivery scan and keep it delivered. Duties paid online (`AARPAY`)
  follow the release that asked for them, so they are in transit, not a return to customs. Pickup and customs are set as `current_stage` because the status
  vocabulary has no value for them.
- A return stays open until the parcel is back with its sender: `RE1`, the `RETOUR` group and
  other return wording are an exception, as the shared rules read a return under way, and only
  `DI2` (groups `DESLREXP` and `DESMDREXP`) or wording that has the sender receive it is returned.
  Apps treat a returned parcel as finished.
- A platform's scan filed after the delivery, that night for instance, leaves the parcel delivered while La Poste's
  progress bar ends on the delivery.
- `DESCFM` ("La réception de votre envoi a bien été confirmée") comes days after the delivery under
  its code, `DI1`: a notice that keeps the delivery and its day, not a second one. Without a
  delivery before it, it is the delivery.
- The scans after `RE1` are the parcel's way back once one of them shows it: a parcel sent from France is
  there again, or on its way (`ACHORI`), after a return decided abroad, or its sender receives it. An
  import that passed through France before a wrong country does not count as back. Movements and
  rounds are then an exception and La Poste's ordinary delivery scan is returned. The decision alone does
  not turn them: a depot's return for a wrong address was followed by the round and the recipient's
  letter box, and an import refused at its origin can leave again.
- Scans in France, its overseas departments and Monaco, whose post La Poste runs,
  keep the feed's timestamp, which carries its offset; impossible dates are
  dropped. That holds for imported tracked mail's arrival and transit in France
  too: the posts that relay them,
  Royal Mail and India Post, show the same instant to the minute. A partner
  post's scan abroad shows that office's wall clock under the wrong offset:
  Colissimo gives it the Paris offset, and imported tracked mail ("Lettre et PPI
  import suivi") reads it as UTC and shows it on Paris's clock. So does an
  international tracked letter sent from France (an `L` number ending in `FR`): a
  Dutch scan of one reached the feed before the instant it was labelled.
  Those scans are read in the country's zone, or kept as `local_time` when the
  country has several. Other products keep the feed's instant until their partner
  scans are compared with the partner's own. The app's identity policy lets a corrected Colissimo scan
  take over the row stored under the Paris label.
- A sender's announcement (`EXPANN`, `DR1`) that some senders date by its day alone comes at
  midnight on Paris's clock, where the others carry their time of day. It keeps that day in
  `local_time` instead of a midnight nobody scanned.
- Colissimo enters some transport scans at their planned time, before they happen. A scan
  dated more than five minutes after the lookup is held back until it is due (`plannedScans`).
- `contextData.partner` names the foreign carrier after export; it becomes
  `delivery_carrier` and `delivery_tracking_number`. Its name can be French or the
  postal union's company name. A brand with several networks, such as DPD, is
  read from its link: DPD with myBRT's link is BRT. An item whose `product` is
  Chronopost names Chronopost instead, whose own tracking holds the scans and
  references this feed can omit, so the tracker asks it too.
- `contextData.merchantName` is the sender the tracking page shows, unless it repeats
  the point in `removalPoint.name` or reads "LA POSTE". While the
  parcel waits for collection, `removalPoint.name` names the post office, locker
  or shop holding it and becomes the pickup point. The feed has no address for
  it, but `removalPoint.idPoint` is the point's id on the locator, whose page
  carries the point's record as JSON in `Yext["profile"]`. When its `meta.id` is
  that id, the record's street (`address.line1`, with the building or shopping centre
  of `line2` after it) and its postcode and town follow the name on their own lines. The point's phone and
  coordinates are not read. A parcel collected there keeps the point; one brought to the door has none.
  A post office also gives the last day to collect (`endDepositDate`), which
  the feed keeps after the parcel left. A shop or locker gives none: there it is
  the day the notice's delay ends, counted from its scan, 5 days in a locker
  (its name says CONSIGNE) and longer in a shop.
- The record's `hours` are the point's opening hours (`pickup_hours`). A post office's
  `normalHours` is not its ordinary week: they are the next seven days, a public holiday or a closure
  written into its weekday, and `holidayHours` the fortnight after them by date. So they are read as
  days with a date, the first being a week before `holidayHours` begins. A shop or a locker has no
  `holidayHours` and its `normalHours` is the ordinary week, which tells no public holiday. A point
  marked `closed` is shut for a time and gets none, nor does a shop whose week is closed on all seven days.
- [locator.ts](locator.ts) reads the same record for [Chronopost](../chronopost/README.md) and
  [DPD France](../dpd-fr/README.md), whose parcels wait at the same shops: they name a point by its address,
  which the locator's search takes.
- `arrivalCountry` repeats `originCountry` on some international items, inbound
  ones included. Such a pair stands only while every scan stays in that
  country; otherwise a delivery scan's country is the destination. A foreign
  post's own UPU item still in its country names where it comes from, so a pair
  naming that country gives no destination.

## Rejected approaches

- Scraping the public tracker page: it calls this keyless feed itself.
- Retrying a 403 with backoff: the hiccup is brief, so waiting only spends the
  user's deadline.
- Treating every non-zero `returnCode` as not-found: that reports parcels
  missing during a provider outage.

## Limitations

- `location` is the event's country; the feed has no city, and its Chronopost
  items carry no country either.
- `estimHourMin` and `estimHourMax` give some parcels a slot. Their time of day is La Poste's, their
  date is not the delivery's: its page shows the hours beside `estimDate`, and so does the adapter.
- A missed parcel that "sera mis en livraison demain (hors dimanche et jours fériés)" (`DISIPPREZ`)
  comes with no `estimDate`, so that day is read from the sentence while the scan is the newest.
- The delivery estimate is dropped once the shipment is final or delivered: a
  delivered item can stay non-final with its delivery time as the estimate.
  La Poste stops dating a parcel it still has once that day no longer holds, as
  after its recipient chose a post point or while the parcel waits there, so an
  undelivered answer without `estimDate` withdraws the earlier day
  (`expected_delivery_withdrawn`). An item another carrier delivers does not:
  that carrier's tracking dates it. An estimate that is the last day to collect a waiting parcel
  is not a delivery's, so it counts as none.
- The delivery address comes from the shipment's `recipient.address`, or from the
  `recipientAddress` of the newest scan that states one. The feed's events name no
  signer.

## Testing

`npm run test:carriers:live -- testing/frenchDirectCarriers.live.test.ts`
(no env vars) checks a wrong number gets a clean not-found or the recognized 403.
