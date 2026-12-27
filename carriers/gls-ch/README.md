# GLS Switzerland

GLS parcels in Switzerland and Liechtenstein, tracked through the GROUP
recipient service behind `gls-group.eu`. This folder holds the shared GROUP
implementation (parser, status map, URL builders); [gls-de](../gls-de/README.md)
imports it unchanged. [gls-fr](../gls-fr/README.md) uses a separate French
endpoint. `gls-group.eu` links are routed by country path (see each `carrier.json`).

## How it works

`direct`, up to two GETs under `https://gls-group.eu/app/service/open/rest/GROUP/en`
(15 s timeout, 1 MB cap), with the frontend's `caller=witt002` and `millis` params.
A request that fails to reach GLS, or hangs, is sent once more: until then a
request gets at most half of the time left, so the retry fits in the rest.

1. `rstt029?match={number}`: anonymous overview. Progress bar, status and
   delivery owner, no history. It also translates a Track ID into the numeric
   parcel number the detail call needs. A Track ID is 8 characters, or the 6
   letters of a notification card. GLS keeps some parcels, such as GLS Denmark's,
   under their 8-character Track ID: the overview gives it back as the parcel
   number, with no owner, and the detail call is asked for it, listing the
   network's own numbers as references. Without a stored postcode, this is the
   whole result, a status without scans marked `summary_only`; an overview
   without a status asks for the postcode.
2. `rstt028/{parcelNumber}?postalCode=…&tuOwnerCode=…`: detailed history, gated
   by the recipient postcode. `tuOwnerCode` is the overview's `REQUEST` owner.

A 404 with GLS's own `lastError` code means "no such parcel" and raises
`GLSSwitzerlandTrackingError` (a `NotFoundError`; gls-de narrows on it with
`instanceof`, so keep the class): `E000` for an expired parcel or `E206` for an
unknown number on the overview, and `E000` on the detail. `E609` or `E800` on
the detail is a postcode that does not match the parcel the overview found: the
answer is the overview's status, as without a postcode, with
`dpd_postcode_verified: false`, so the owner sees where the parcel is and can
correct the postcode. When the overview has no status either, it is an
`input_required` error for the postcode with reason `postcode_mismatch`. Any other
404 is inconclusive, and a 400 or 403 can be a challenge, so it stays an
upstream error.

## Notes

- A GLS parcel number is 11 digits, printed with a check digit as a 12th
  (weights 3, 1, 3, … from the right, plus one). Nine other carriers share
  the 12-digit shape, so detection offers GLS for it only when that digit
  passes. GLS numbers are never 13 or 14 digits.
- A Track ID can be letters alone, so detection offers GLS, and the adapter sends, any eight
  letters and digits with a letter. Loggi's codes share the shape, so GLS stays a low-confidence suggestion.
- Identity: the parcel must echo the number on `tuNo`, `trackId`, `trackingId`
  or a track/parcel reference. A 12-digit printed number may come back as its
  first 11 digits (documented in GLS ShipIT), so that alias is accepted by exact
  prefix only. A Track ID is not echoed, so a single result is accepted,
  unless it names another Track ID of the same kind (8 characters, or a card's
  6 letters). GLS can also file a parcel number of 11 or 12 digits under its
  Track ID alone: a single overview row naming nothing but that Track ID is
  accepted, its status read without a postcode, and with one the details are
  asked by the Track ID and must name the number or its first 11 digits. A row
  naming any other number stays a different shipment.
  Two matches are ambiguous; none is a different shipment, except
  for a GLS Netherlands parcel number of 14 digits outside the `00` form. The
  overview files it under another GLS number without echoing it, so its answer
  alone is inconclusive (`filed_under_other_number`). The detail of that other
  number names it as "Netherlands parcel number": with a postcode the parcel is
  read there, and a detail that does not name it, or a refusal, stays inconclusive.
- Swiss Post last mile: when the overview names owner `DELIVERY`/`CH01`, the
  result carries `delivery_carrier: 'swiss-post'`. The detail can leave
  it out, so the overview's reference is merged back in.
- The code of the detail's `DELIVERY` owner starts with the country the parcel is delivered in, from
  the pre-advice on: that is the destination, except on the way back to the sender.
- Status comes from the progress-bar code, then the newest classified event.
  The displayed text is the newest event's wording, because the heading text
  goes stale (a locker drop reads "Delivered" while the parcel still waits).
  `DELIVEREDPS` is `ready_for_pickup`. The bar's `retourFlag`
  marks a return, also when the sender's receipt reads `DELIVERED`: the scans after the row that
  sends the parcel back read as the way back, an exception, and the delivery as the parcel
  returned. The bar has no hand-over step: an `INTRANSIT` heading over a newest scan that is the
  acceptance keeps `accepted`, so the result is never a step ahead of every scan,
  also when GLS picked the parcel up from its sender before the hand-over, or
  an earlier collection failed there.
  When an older scan, the sender's ParcelShop drop-off, already accepted the
  parcel, GLS collecting it from the shop is its first move: that scan reads as
  transit, so the heading and the newest scan agree. The heading can also stay
  in transit after the newest scan puts the parcel on the day's round ("The
  parcel is expected to be delivered during the day."): the parcel is then out
  for delivery, as the scan and the round's arrival slot say. The bar has no step
  for a hold or a missed visit either: a newest scan that tells one stands over a
  heading in transit or at the final parcel center until a scan carries the parcel
  on, but a collection called off does not. After a round that could not deliver,
  the driver can leave the parcel at a ParcelShop. The heading
  then stays `NOTDELIVERED`, but a newest scan at the shop makes the parcel
  `ready_for_pickup`. A heading that tells a problem no scan has yet gives the
  displayed text itself.
- `CANCELED` is `exception`, as other carriers file a cancellation: the parcel
  will not be delivered. A collection order GLS calls off because the driver
  found nothing to take never reached GLS, so nothing went back to the sender;
  its label and driver rows before the cancellation are `registered`.
  `NOTPICKEDUP` ("Not picked up") is that order's driver failing to take the
  parcel from its sender, as one away on holiday: `exception` too, not a return.
- Codes beat wording: codes are stable across languages. Rows without a code use
  wording rules ordered negatives first, then `core/status`'s multilingual
  classifier. A row keeps its event number as `provider_code`, not its status
  code, so the app's review asks those wording rules alone (`statusMap`).
- The service words a scan in English, German, French, Italian, Spanish, Portuguese and Polish.
  The adapters always ask for English, which the status map and rules read, then show a reader of
  one of the other six the service's own sentence for each scan, from `language.ts`: replies the
  service gave in each language for the same scans. A sentence it gives only in English, marks
  with `#`, leaves empty or words as another step stays English, as the Spanish hand-over, which
  reads as the registration before it. The status map reads a sentence of another language as its
  English, and a scan worded in one language takes over the row stored in another at the same
  instant and place (`identity.ts`, for GLS Switzerland, Germany, Austria and Poland). So does a scan
  whose row was stored with the country before the town, "Germany Dortmund".
- The express service's start centre, hubs and destination centre are transit, and its "in the
  delivery vehicle and will be delivered at the agreed time" is the round, not a forecast.
  "Failed locker booking: Redirection to Parcelshop" sends the parcel on to a ParcelShop it has
  not reached: transit.
- "Handing over the parcel to the recipient at the GLS ParcelShop." is the delivery: the
  shop names itself, but the progress bar then reads `DELIVERED`.
- "The parcel has not been handed over to GLS." is `registered`: GLS knows of
  the parcel but does not have it. It is checked before the "handed over to
  GLS" acceptance, which "The parcel was handed over by the shipper to GLS." words
  with the shipper. So is "The parcel was provided by the sender for collection by
  GLS.", the sender's note before GLS collects it.
- "The parcel has reached the ParcelShop." before any scan of GLS's own is the
  sender's drop-off, `accepted`: GLS collects the parcel from the shop next.
  After one, the parcel waits there for its recipient, `ready_for_pickup`. The
  app's review leaves that row to the adapter.
- "Your parcel was delivered with an electric vehicle." is a note beside the row
  of the drop it describes, at the door or a ParcelShop ("The parcel has been
  delivered at the Parcelshop"): it keeps the stage of the scan before it, so a
  ParcelShop drop does not read as the delivery. "The consignee was informed by
  mail about the delivery/pickup attempt." is GLS's email beside the row of an
  attempt and keeps the stage of the scan before it too.
- GLS can record one step twice within seconds, in a short sentence and in one that goes on after it
  ("The parcel has reached the parcel center." and "… and was sorted manually."): the fuller row stays.
- "The parcel is stored in the parcel center. It cannot be delivered …" is a hold, `exception`: no round went out,
  whatever the reason GLS gives after it but an absent recipient. The centre's daily rows after it are that hold too.
- GLS Poland publishes the group's events with these sentences, as its
  [Event Codes Description](https://developer.gls-poland.com/en/trackandtrace/rest/). It settles the scans no parcel has shown:
  a drop at a parcel station, a parcel box or a post office waits for the recipient, a parcel forwarded to a partner is in
  transit, and a collection that failed or was called off is an exception. No event says a parcel sent back reached its sender.
- Scan date and time arrive as separate offset-less fields and are read in
  `Europe/Zurich` (gls-de relabels the timezone only), but for scans in Finland, which are on
  Finland's clock: in Switzerland's, a hand-over there came after GLS had listed it. A time of `00:00:00` is a record GLS keeps
  the day of, such as its customs documents': the row tells its day alone.
- The estimate is the `arrivalTime` text: a day, that day's slot ("20-Jun-2026, 09:30 - 11:45")
  or a range of days. It is dropped once the parcel is delivered, in exception or at a
  ParcelShop, where the same field holds the moment it came there. Without the postcode GLS lists
  no scan, and that field ("15-Dec-2026 at 15:23 o`clock") dates the delivery, on the scans' clock.
  `infos` names GLS's product, the service.
- GLS keeps showing a slot it missed, such as "20-Jun-2026, 11:00 - 12:00" while the parcel
  reaches a parcel centre that evening. A scan after the slot's end, or after its day while the
  parcel is out for delivery, withdraws the estimate (`expected_delivery_withdrawn`): a round still
  out after its slot keeps the day alone. A date without a slot holds through its day. The scan
  that keeps a parcel at the centre "to be delivered at a new delivery date" withdraws the estimate for
  that day too, unless a round follows it.
- While the parcel waits at a ParcelShop, its `parcelShop` object, the one the
  tracking page prints, gives the pickup point: the shop's name, then its
  street and town on their own lines. Without it, the scan that names the shop
  gives the name alone. A delivered parcel has none, collected there or not.
- The object words the shop's hours for a reader, so they come from the directory behind the page's
  own map, asked by the shop's id with the key the page gives every visitor, once a day while a
  parcel waits. The answer must be for that id and postcode. A Swiss shop is a partner's: only
  `fullPsID` names it there, `psID` alone finds none. The directory leaves out a day the shop is
  closed, a coming public holiday among them, and dates its vacations. A shop that is closed for the
  week to come or under maintenance shows no hours, nor does a private ParcelShop (`KEEPER`), as on
  the page.
- The reply has no `parcelShop` for a parcel GLS Spain, Portugal or Italy delivers, though its
  scan says the parcel is at a shop. Once it waits there, or was collected there, that country's
  own tracker is asked for the point ([nationalPoint.ts](nationalPoint.ts)):
  [GLS Spain](../gls-es/README.md)'s takes the group's parcel number with the postcode, for
  Portugal too, and [GLS Italy](../gls-it/README.md)'s takes the national number its site's search
  gives for the group's. Without that answer the parcel has no point, as in Finland, for which the
  group's reply names no shop either.
- `recognizes(number)`, the adapter's `recognize()`, reads the overview alone.
  It takes the overview's not-found codes as an unknown number and keeps any
  other failure one. Carrier recognition uses it, and the user is then asked
  for the postcode.
- The postcode is a tracking credential: sent only to `rstt028`, never to the
  overview, never logged.
- The detail gives the recipient's name and address (`receiver_name`, `receiver_address`)
  and, once delivered, who signed (`signed_by`). A scan's location holds its ParcelShop's
  name, postcode, town and country, "Dortmund, Germany"; its street is left out, as are the phone number,
  whose owner GLS does not say, and the references.

## Rejected approaches

- Scraping the tracking page — the frontend's own JSON endpoints are simpler.
- Asking for the postcode before the overview — the overview must run first to
  resolve a Track ID and read the Swiss Post handoff.
- Sending the postcode to the overview — it has no use for it.

## Limitations

- No history without the postcode, which is why the form asks for it. A lookup without one shows
  the overview's status.
- GLS Germany recognizes the same numbers through the same overview.
  Recognition chooses this network for a parcel number when the caller's country is Switzerland or
  Liechtenstein, and otherwise GLS Germany, whose tracker also takes postcodes
  outside Switzerland. A Track ID goes to GLS Germany wherever the caller is: it needs no
  postcode there. Group-wide `/EU/` and `/GROUP/` links go there too,
  this carrier's own portal links included. A Swiss parcel also lands here
  through a `/CH/` link or by picking it.

## Testing

`npm run test:carriers:live -- carriers/gls-ch` (no env vars;
checks that a retired published example and a wrong number both return a clean
404). Fixtures are constructed in the endpoint shapes with synthetic values.
