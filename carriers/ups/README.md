# UPS

Global UPS tracking from UPS's official Track API when the deployment has an app on
developer.ups.com, and otherwise from the site's own `GetStatus` JSON, read through a browser
because Akamai blocks plain HTTP. Parcels handed to a national post for the last mile are
still reported from the UPS record.

## How it works

The adapter accepts `1Z` numbers, the twelve digits of a delivery notice (InfoNotice), the 18-digit
sequence numbers UPS Mail Innovations and WorldShip assign, and the 26-digit USPS package barcodes of
the `9261` and `92419` families whose USPS check digit passes, which Mail Innovations (Ground Saver)
prints. On `92419`, UPS's [own code](https://www.barcodefaq.com/usps-postal/ups-mail-innovations/)
behind the mailer's nine digits has to start with 5. UPS's tracker answers both kinds as Mail
Innovations shipments. Anything else is rejected before any request.
Detection selects UPS only when the last digit matches the check digit over the 15 characters after
`1Z` (a letter counts as its ASCII code minus 63, mod 10; weights 1, 2 from the left); a mismatch
stays a suggestion. A letter O typed for a zero, which fails that check and holds once read as the
zero, is read as the zero, the number UPS's tracker knows.
Such a barcode suggests UPS beside USPS, since other shippers' USPS parcels carry `9261` too.
Eighteen digits from `80`, the sequence numbers Mail Innovations prints, suggest UPS
first ([a public report](https://github.com/sailrish/shipit/issues/38)); other carriers write
eighteen digits too, so the number stays a suggestion. Other sequence numbers reach UPS when a
provider names UPS for them. UPS's
[list of formats](https://web.archive.org/web/20250204191042/https://www.ups.com/us/en/support/tracking-support.page)
names the sequence numbers and puts no letter but `T` before ten digits, so the `H`, `J`, `K` and `V` waybills of an
open-source list stay with the carriers whose rules take them.

1. `api` (only with `UPS_CLIENT_ID` and `UPS_CLIENT_SECRET`): the official Track API
   ([api.ts](api.ts)), with the credentials of an app that has the Tracking API product.
   - Buy a token with `POST https://onlinetools.ups.com/security/v1/oauth/token` (client
     credentials over Basic auth) and keep it until a minute before it ends. Lookups share
     one token request, which ends with the lookup that started it; a lookup that waited on it
     then asks again. Both calls send the host's User-Agent.
   - `GET /api/track/v1/details/{number}` with the token, a fresh `transId` and
     `transactionSrc`. It gets at most 15 s, and never more than half the lookup's time.
   - UPS's not-found answer (warning `TW0001`, alone or with HTTP 404) and a check-digit
     refusal end the lookup. Any other failure, a refusal of the credentials included,
     goes on to the browser.
   - `UPS_API_URL` points the step at another host, such as UPS's Customer Integration
     Environment `https://wwwcie.ups.com`. It must be https; otherwise the step fails.
2. `trawl` (whenever a browser service is configured): loads
   `https://www.ups.com/track?loc=en_US&tracknum=…&requester=ST/trackdetails` with
   `captureResponses` on `POST https://webapis.ups.com/track/api/Track/GetStatus?loc=en_US`
   and parses the latest matching reply the page itself received. A refusal or malformed
   final reply overrides older successful replies. With no matching capture, or a final
   HTTP 428 verification response, it parses the rendered page instead: current status
   and, once delivered, where, with no history. That answer is marked `summary_only`, so
   an enabled provider can supply the history.
   UPS compresses its reply for a delivery notice, and the service hands over no compressed
   body. The page's head names the parcel's `1Z` beside the notice, so the parcel is asked for by
   that number, at the official API when there is one and otherwise on its own page. If that
   fails, the notice's page gives the status. The search form with UPS's "may be invalid or
   not active yet" means there is no such notice.
   Its ship-to town is the recipient's, never the banner's place.
3. `direct` (only without a browser service): plain HTTP with an in-memory cookie jar.
   - Fetch the tracking page, check it set the `X-XSRF-TOKEN-ST` cookie, then POST
     `GetStatus` with that value as the `X-XSRF-TOKEN` header. Cache the session.
   - A cached session that gets rejected fetches the page once and retries; a second
     rejection drops it.
   - If the API call fails recoverably, the fetched page is parsed as a rendered page. Otherwise it fails
     with `ChallengeError('UPS challenged direct tracking; configure FLARESOLVERR_URL for
     browser fallback')`. Rate limits retain their own error and retry hint.

In practice Akamai holds `GetStatus` open until the timeout (20 s direct) for any session a
browser did not establish. A deployment without a browser service therefore gets only the
rendered status, after that wait.

Recognition, for these barcodes and sequence numbers from `80` only, asks the Track API alone:
one request, whose not-found is UPS's answer, so it never opens the browser. Without the API's
credentials it fails. USPS's recognition needs the browser, so for these barcodes UPS answers
first, over HTTP. UPS can have the whole history of a parcel
that USPS's page does not find.

## Notes

- The API's reply becomes the same result as the page's: the same codes, stages, clock
  rules and ship-to country. Its towns come in capitals and its places as codes; they are
  written like the page's ("Koeln, Germany", "Des Moines, IA, United States"), so a scan
  read once from each source stays one scan. The page writes a delivery's place, and its
  delivered banner's, the API's way ("KOELN, DE"), and it is rewritten the same way.
- A delivery notice is a number of its own: the reply names it as `requestedTrackingNumber` and the
  parcel's `1Z` as `trackingNumber`, which becomes `canonical_tracking_number`. Both have to fit, or
  the reply is refused. UPS's page answers it; the API step is skipped, since nothing
  shows that the API knows such a number.
- Credentials UPS refuses (HTTP 400, 401 or 403 for a token, or a second 401 on a fresh
  token) fail the step at once for ten minutes, as a transport failure, instead of asking
  again on every lookup. Errors carry neither the credentials nor the token.
- The status type (`D`, `I`, `P`, `M`, `X`) sets the status only when the newest scan's code,
  notices aside, is unmapped.
- Lookups are serialized per adapter instance: the jar and XSRF token are shared, and two
  concurrent refreshes produce a session that belongs to neither.
- Direct HTTP 401/403/419, or a page with no token, raise `UPSSessionRejected` (a
  `ChallengeError`), which the refresh-once logic reacts to. Any other HTTP error, including
  404 but excluding 429, is indeterminate: it proves nothing about the parcel and must not start a not-found
  cooldown.
- HTTP 429 from a direct request, captured status call or browser page stays rate limited.
  Numeric and HTTP-date `Retry-After` hints are retained. A throttled session is neither
  refreshed nor discarded, and rendered HTML cannot hide the throttle.
- UPS's status call answers HTTP 500 in bursts. Within one, the browser's call failed again
  for lookups that followed within minutes and was answered after a longer pause. The page
  also fails in bursts: it stays on Akamai's interstitial, or every browser tier fails
  outright, until the browser service runs out of tiers or time, and the service answers
  HTTP 500 itself. After a captured 500, or a failed last browser tier, the `trawl` step
  rests for five minutes per browser service, shared by every tracker in the process: it
  fails at once with `UPSStatusHeldError` (indeterminate), which the step record names, and
  the caller's next source answers. A restart forgets the rest.
- `direct` is disabled whenever a browser exists, with no cooldown probe: every probe costs
  the full direct timeout and hits the same block.
- Each scan's `actCode` is kept as `provider_code` and mapped to a stage
  ([statuses.json](statuses.json)). One wording can cover two codes: `OR` and `AR` both read
  "Arrived at Facility". One code can cover two steps: `DP` worded "Order Processed: In Transit to
  UPS" is the parcel on its way to UPS before its first scans, read as accepted like `AG`, not a
  departure. Codes no reply has shown yet follow UPS's own list of exception codes, as
  [RocketShipIt's documentation](https://docs.rocketshipit.com/php/1-0/tracking-parameters.html) copies it; UPS's scans
  reuse some of them, and there the replies decide. An unmapped code gets no stage; the sync classifies its wording.
  A scan UPS sends with an empty code, like the clearing agency's customs note, is read only
  by its whole wording as the map records it.
- The newest scan's code sets the current stage and status. `progressBarType`, then the
  prose, decide only when that code is unmapped. The token reads `Exception` for a mere delay,
  and the prose's "will be delivered" is a delivery still to come, not one.
  The receiver's delivery instructions (`L0` or `L8`) are a notice, not a scan: the scan before
  them decides, so a parcel UPS has only the label for does not read in transit, and one out for
  delivery stays so. The warehouse scan (`WH`), minutes after a customs hold, is one too: the
  held parcel stays held. So is the record of a UPS Mobile shipment linked to the number (`9C`),
  in the second after a drop-off. So is the label (`MP`) UPS writes hours after the pickup: the label
  told late, so the origin scan after it is no step back, and its words no longer say that UPS "has not received the package yet". A request right after the label, such as a service upgrade
  (`ZA`), and the notice that the package is on its way (`DA`) keep the label's stage: the origin scan after them is no step back. The receiver's
  delivery change that sends the parcel back (`ZC`, "will be returned to the sender") is an
  exception, a return set up; so is the final attempt under `49` that says UPS is returning the
  parcel, and the return UPS words as in process under `UF`, days after a clearance that asked for documents,
  and the notice that the package will be returned under `DL`, `BA` or `TI`, on the parcel or on the label of its way
  back. A damage reported (`HE`) after the delivery or the return, a missed delivery or while the parcel waits at an access point changes none of them. The scans after either are the return leg: its movements and rounds are the return under
  way, an exception, and its delivery is the parcel back with the sender. `UA` marks it made. An acceptance
  code after the delivery leg, such as the "Pickup Scan" when UPS collects a parcel from the
  access point it waited at, is transit. So is one after a facility scan: the origin scan (`OR`)
  at a hub the parcel flew to after its export scan and departure.
- Duties or taxes due (`7F`) and the hold until they are paid (`OQ`) set `recipient_action`
  to `duties` by their code, whatever words UPS adds beside it, and clearance awaiting the
  importer's identification number (`B5`) sets `tax_id`. Import charges collected at the
  door (`1C`) are transit: the parcel goes on, and nothing is asked before it moves.
- The API gives the import charges a receiver still owes (`paymentInformation`, type `ICOD`) as one
  sum, UPS's own fee inside: the `customs` of `import_charges`. An entry at zero owes nothing, and the
  answer for a parcel paid for has none. A `COD` entry is the price of the goods and is not read.
- UPS's reminder to collect a parcel before its hold ends (`5G`) is `ready_for_pickup`: the parcel
  is returned only if no one collects it. Alone, it does not say where the parcel is held.
- `pickup_point` names the access point while the parcel waits there, its newest scan `2Q` or `ZP`
  with or without the reminder (`5G`) after it, and once it was collected there (`2W`). Replies
  can carry an access point the parcel never reached or has left. It is the business name, then the
  street and the town on their own lines when the reply gives both (`upsAccessPoint.location` on the
  page, `accessPointInformation` in the API), as the tracking page shows them. The attention name is never read: it can name a person.
- `pickup_deadline` is the day the API gives with the access point (`pickupByDate`), while the parcel
  waits there. The page's own field for it is not read.
- `delivered_at` is the delivering scan's time; `destination_country` the ship-to or delivery
  country code.
- `receiver_address` is the ship-to address, else the delivery address: the street lines, then
  "City, ST 12345" when a state or province is named and "12345 City" otherwise. Once the parcel
  is delivered, `receivedBy` is `signed_by`, and where the courier left it (the page's `leftAt`, the
  API's `deliveryInformation.location`) is `delivery_note` and closes the delivering scan's words: "DELIVERED (Front Door)".
  "Other" names no place, so it is no `delivery_note`.
  The API also names the destination, which becomes `receiver_name`.
- `weight_kg` and `dimensions_text` come from the API, in the units its reply names.
- A government agency's release and "A hold on your package has been resolved." move the parcel on
  under the codes that otherwise hold it at customs, and the latter ends what `B5` or `7F` asks.
- `service_name` is the service `additionalInformation.serviceInformation` names, without
  the trademark signs UPS adds to it.
- A parcel UPS hands to the U.S. Postal Service for the last leg (Ground Saver, for one) has
  its USPS number in `additionalInformation.postalServiceTrackingID`, which the page offers
  as USPS tracking. It becomes `delivery_tracking_number` with `delivery_carrier` `usps` only
  when it reads as a USPS package number; a routing barcode keeps the package number after
  its ZIP code. `LX`, `YH` and `YC` are the hand-off, the post office's receipt and its
  delivery. UPS takes some of these parcels to the door itself and goes on naming the USPS
  number: one it upgraded ("We have upgraded the package as requested"), or, without one of
  those three codes, one it announces for its own round (`2U`, `OT`) or delivered. USPS is not
  named for them.
- Prose arrives HTML-escaped (`We&#39;re`, `&#174;`) and is decoded.
- Scans are worded in the reader's language for a reader of German or French. The Track API
  words them for its `locale` (`de_DE`, `fr_FR`); the adapter asks in English, which the map
  reads, and words each scan from UPS's own sentence in [language.ts](language.ts), taken from
  its replies in each language. Left in English: what UPS's German leaves in English, such as
  the export and import scans, a government agency's hold or release, which shared rules read
  by its English, the service upgrade the French calls an update, and the duties due, which the
  German reply gives in Spanish. The status map and the identity policy read a worded scan as
  its English, so a scan read in two languages keeps one row.
- A 402 "Invalid Request" for a number whose check digit fails is `InvalidInputError`, from
  either step. Other refusals stay indeterminate.
- A reply naming another number is a `SchemaError`, and so is one with several parcels
  unless exactly one names the number.
- Error 504 in a successful reply that names the number is `NotFoundError`, from either step:
  UPS has no record of it, expired or not active yet, and its own page reads the code that
  way.
- Error 298 or 299, as the reply's status or a parcel's error, is `UPSUnavailableError`, an
  `IndeterminateError`, from either step. UPS's page reads them as "the system is temporarily
  unavailable". The rendered page never stands in for them. Other error codes keep the
  "could not locate" result.
- The app scan-identity policy updates a scan when UPS adds its location, provided its
  exact instant, wording and known stage agree, or when a delivery gains where the parcel was
  left or a place its postcode. Conflicting locations and distinct
  messages at one instant remain separate. Wording is compared with HTML escapes decoded.
  Two scans with activity codes must share the code rather than the stage, and their town
  rather than their wording: the API leaves out the page's second sentence ("— Your
  package is on the way"). A scan stored before codes were kept was staged by its
  wording, so a coded scan need not share its stage.
  UPS also re-codes the scan that loads a parcel, at its own second. A stored round (`OF`, `OT`)
  takes the processing scan (`DS`, `YP`) or the other round UPS lists in its stead, whose real
  start is a later scan. A processing scan that becomes the round keeps its row and the round is
  a new one: changed in place, it would reach nobody as news.
- The rendered-page parser reads only the active progress-bar milestone. Reading the whole
  bar classified label-created parcels as out for delivery. The banner's one event has no
  code; "Label Created", "On the Way", "Out for Delivery" and "Delivered" get their stage from
  the map, other banners none. Coded scans' wording is never read without its code.
- Each scan comes as a UTC pair and a local pair with the place's `gmtOffset`. The time is the
  UTC pair's instant, to the second, written on that offset when the local pair reads the same
  minute on it, so a consumer reads the scan's day where it happened, including `+00:00` at a
  zero offset. Otherwise it stays in UTC, written `Z`, so a consumer does not take UTC for the
  place's clock. Without the UTC pair the local pair and its offset are the time.
  A local pair without an offset stays `local_time`, a scan dated by its day alone, as some
  drop-offs are, keeps that day as `local_time`, and other text stays `provider_time_text`;
  no zone is guessed. Some label scans come with no clock and get none.
- UPS can state the offset a place keeps in the other season. After the clocks went back it
  dated deliveries in France and California on the summer offset: each reached its answer an
  hour after the instant that offset gives, and the wall clock was the place's. A scan whose
  offset its place's zone cannot have at that wall clock, but has at another time of year,
  keeps the wall clock as `local_time` and is dated in that zone (`time_zone_basis` `place`).
  A place has a zone here when its country keeps one civil time, without Spain and Portugal,
  whose islands keep the mainland's other-season offset, or when its state or province does
  all through, as California does and Texas does not. The scan keeps its stored row
  (`matchWallClock`).
- UPS enters some departures and loadings on the delivery vehicle at their planned time,
  before they happen. A scan dated more than five minutes after the lookup is held back until
  it is due (`plannedScans`).
- UPS stamps some deliveries it records under `F4` at a whole hour that ends the delivery day,
  such as 19:00 or 23:00, and lists them hours before that hour. That hour is not when the
  parcel was delivered, so such a scan keeps only its day as `local_time`: it is not held back,
  and gives no `delivered_at`. An `F4` at another time keeps that time.
- The scheduled delivery date has no year, and a late parcel keeps the day it missed. The adapter
  picks the last year that puts it at most 90 days ahead.
- A parcel that waits to be collected or goes back has no estimate, whatever day the reply names.
- The API's rescheduled day (`RDD`), else its scheduled day (`SDD`), is the estimate. A
  `deliveryTime` window with a start and an end makes it a slot on that day
  (`YYYY-MM-DD HH:MM–HH:MM`); end of day (`EOD`) and a commit time (`CMT`) leave the day.
- UPS drops its day when a round fails or is put off, and the scan promises the next business
  day ("We'll make a second attempt the next business day."). That weekday is the estimate
  until a later scan ends the round, a change the receiver asked for included.
- The canary URL is a static PDF so the canary itself is not challenged.

## Mobile API lead

The official [UPS APK](https://play.google.com/store/apps/details?id=com.ups.mobile.android)
delegates tracking to native code despite also containing a React Native bundle.
Its detail read is `POST https://onlinetools.ups.com/api/molws/v2/tracking/details/{number}`
with locale, an empty nickname body and a bearer token. Set both
`AddPackageToTrackHistory` and `GetNicknameFromTrackHistory` to false for an
independent lookup. The separate `TrackHistory` methods modify saved tracking
records; they are not the parcel's scan feed.

Guest tokens use `/security/v1/distributed-apps/authorize` and `/token` with
`audience: anonymous` and a code challenge/verifier. The request builder also
sends version and `X-Firebase-AppCheck` headers. Plain HTTP guest authorization
is rejected with 401; the presence of the App Check header alone does not establish
whether attestation is enforced. This route needs a verified guest session before
it can replace browser retrieval. Application configuration and tokens stay outside Git.

## Rejected approaches

- Calling `GetStatus` without loading the page first: 401 without the page's cookies.
- Replaying the browser's cookies over plain HTTP: Akamai holds that call open too, from
  datacenter and residential IPs alike.
- Parsing the rendered page as the primary path: it has no history.

## Limitations

- No dimensions, and a delivery window only from the API. The weight field comes back empty.
- No sender name: `senderShipperNumber` is the shipper's account number.
- Without API credentials or a browser service there is no history.
- Mail Innovations barcodes of other USPS families, and their routing barcodes after `420`, are not
  accepted: no saved or public example shows UPS answering one.
- UPS's list of formats also names `T` and ten digits, nine digits, freight and ocean bill
  numbers and Mail Innovations package IDs (`MI`, a six-digit customer number and the shipper's
  own ID). No saved or public example of one exists, so nothing shows whether UPS's reply names
  the number asked or the parcel's `1Z`, which the identity checks need to know; the adapter
  refuses them before any request and providers serve them.
- A delivery notice's number has no check digit or fixed start, and many carriers write twelve
  digits, so detection never suggests UPS for one: it is read when UPS is chosen or a ups.com link
  names it.
- The proof-of-delivery link and the access point's attention name, hours and coordinates are
  in the reply but never kept; a test asserts it.

## Testing

`UPS_CLIENT_ID=… UPS_CLIENT_SECRET=… npm run test:carriers:live -- carriers/ups/api.live.test.ts`
checks the credentials on a synthetic number; `UPS_LIVE_TRACKING_NUMBER=…` adds a real
shipment read through the API alone. The wrong-number canary in
[`testing/browserProtectedCarriers.live.test.ts`](../../testing/browserProtectedCarriers.live.test.ts)
accepts either a clean no-result or the exact challenge error above:
`npm run test:carriers:live -- testing/browserProtectedCarriers.live.test.ts`.
