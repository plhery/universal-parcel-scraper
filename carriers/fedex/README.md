# FedEx

Global FedEx tracking from FedEx's official Track API when the deployment has keys for it,
and from the site's own tracking API, captured through a browser: the browser service, then a
private windowed Chrome when the deployment has one. Akamai refuses the browser service's
sessions in spells that last hours, so without keys or that Chrome this adapter is unreliable
and the router's universal-provider fallback does a lot of the work.

## How it works

The adapter accepts 12-, 15- or 20-digit numbers (spaces, dots and dashes stripped) and
rejects anything else before any request, except a scanned label barcode, which it tracks by
the number it carries: a 22-digit `96` Ground barcode by its last 15 digits, a 34-digit
barcode by its last 12 behind two zeros. Detection prefers FedEx for a 12-digit number whose
last digit matches (weights 3, 1, 7 from the left, sum mod 11, then mod 10), for a 15-digit
Ground number whose last digit is its GS1 mod 10 check, outside the `8880`, `8881`, `36000`, `31000`
and `30000` ranges that J&T Express Brazil's and Andreani's waybills start with, and for a 22-digit `96` barcode whose
embedded number passes its check; it drops FedEx otherwise. It selects FedEx for a 34-digit
barcode whose embedded number passes its check: no other carrier issues that length but USPS,
whose `420` barcodes can carry zeros where the layout expects them, so behind `420` FedEx is
only suggested, and USPS is selected when its package identifier would be. It also selects
FedEx for a 20-digit Ground Economy number (formerly SmartPost) starting `6129` or `7489`: a
USPS package number without its `92` channel, whose check digit passes with the `92` in front.
Such a number written with its `92` is suggested and asked without it: DHL eCommerce and USPS
workshare mailers print the same `926129` and `927489` ranges, so it selects no one.
The adapter does not enforce that check, so a number someone insists on still reaches FedEx.
The other shapes stay shared: any 22 digits fit Austrian Post, Estafeta and USPS. Without API
keys, a browser service or a private Chrome it fails at once with
`ChallengeError('FedEx challenged direct tracking; configure FLARESOLVERR_URL for browser
fallback')`.

1. `api` (only with `FEDEX_API_KEY` and `FEDEX_SECRET_KEY`): the API key and secret key of a
   project with the Track API on [developer.fedex.com](https://developer.fedex.com/), whose
   production keys need a FedEx shipping account. `FEDEX_API_URL=https://apis-sandbox.fedex.com`
   points sandbox keys at the sandbox. The keys buy an OAuth token (`POST /oauth/token`,
   client credentials, an hour long), kept until a minute before it ends, which reads
   `POST /track/v1/trackingnumbers` with `includeDetailedScans`. Neither call is bot-gated.
   The step gets at most 15 s, and at most half the budget when the browser follows.
2. `trawl`: loads `https://www.fedex.com/fedextrack/?trknbr=…` (a shell) with
   `captureResponses` on `POST https://api.fedex.com/track/v2/shipments` and parses the
   captured replies newest first. The browser service retains a bounded sequence of matching
   requests and replies through automatic verification and history loading, with time left
   for cleanup. The browser service has a dedicated FedEx route (see
   [`trawl/README.md`](../../trawl/README.md)):
   - it opens the blank tracker and submits its normal form, every time, because the
     result-page form can ignore a submission or keep the previous route;
   - it keeps the page and context only after a reply that matches the requested number
     (request and response) and has a status or scans, or an accepted reply in which FedEx
     says it has no tracking for that number;
   - the context stays on its pooled browser and closes after 2 h idle, 8 h total, any
     failed validation, or a browser restart. The edge refuses new sessions far more often
     than kept ones, so a working one is kept long. The browser outlasts the service's
     recycle count while the session works, within the limits the TRAWL README gives.
3. `browser` (only with `FEDEX_BROWSER_WS_ENDPOINT`): the Playwright endpoint of a private
   Google Chrome that has a window, on a residential address. The edge scores the address and
   the browser together: it accepts that Chrome there with a new context for every read,
   refuses the same Chrome on a datacenter address, and refuses the browser service's Firefox
   in spells on either. The step runs after `trawl` fails with a refusal, a rate limit, a page
   that did not load, or a service or connection that failed, and only with 15 s of the lookup
   left; a reply FedEx gave, such as a number it does not know or a shipment the recipient must
   verify, is not asked for again. Without a browser service it is the only browser step, with
   45 s.
   - It opens the tracking page for the number in a fresh context, under the Chrome's own
     user agent and client hints: an override sets the two at odds.
   - It reads the answer to the tracking call the page makes itself from Chrome's network
     events, since Chrome hands the edge's 403 to Playwright as a failed request (see the
     notes), and parses it as `trawl`'s capture. The read ends with that reply, before the
     rest of the page loads; a page that makes no call within 25 s is read for a challenge.
   - The edge refuses a fresh context's call now and then. The page does not ask again, so after
     a refused call the step loads the page once more in the same context, which calls with the
     cookies the first load earned, when 6 s of its turn remain. The newest answer decides.
   - Its lookups take turns with each other, apart from the other carriers' browsers, which
     its volume would hold up. One whose turn leaves under 6 s ends as out of budget without
     opening the page.

## Notes

- The API's reply becomes the same shipment as the page's: `latestStatusDetail` `code` and
  `description` for the package, `scanEvents` `eventType`, `eventDescription` and
  `exceptionDescription` for each scan, `ACTUAL_DELIVERY` and `ESTIMATED_DELIVERY` from
  `dateAndTimes`, and `holdAtLocation`. `estimatedDeliveryTimeWindow` on the estimated day, or
  without one, becomes `expected_delivery_from` and `expected_delivery` (a slot on the day when
  its clocks carry no offset); a window with one end gives that end's day. The page's
  `estDelTimeWindow`, which it fills once the delivery day is planned, is read the same way
  against its `estDeliveryDt`. Every rule below
  applies to both. A scan's place is its town and its state or province, else its
  country, as the page writes it, then the postcode the API gives. A scan dated
  midnight without an offset keeps its day, as the page's pickup does. Its `NOTFOUND` answer
  is final; any other API failure except recipient verification goes on to the browser.
- A token FedEx stops accepting (401) is replaced once. Keys FedEx refuses are a
  `TransportError` with reason `credentials_rejected` and are not offered again for 10 min.
  429 is `RateLimitedError`, 5xx `UpstreamHttpError`. No failure carries the request, which
  holds the keys or the token.
- A scan read from the API takes over, in place, the row the page's reply stored at the same
  instant with the same stage (and the reverse), so a parcel switching between them is not
  announced twice.
- FedEx writes its generic "On the way" beside a specific scan at the same instant and place,
  as beside "Departed FedEx hub". That copy is dropped; an "On the way" alone at its instant
  or place stays. A scan listed bare and again with its detail after " — " at one instant and
  place, under one code, is shown once, with its detail.
- The newest captured reply decides. A captured 401/403 is a `ChallengeError`, so routing
  applies cooldown and fallback; it is not hidden behind an older 200 from the same page.
- A status without usable scans is a partial summary. Compatible history from an earlier
  reply in the same lookup can fill it; otherwise consumers can ask providers for the rest.
  A failed or unreadable final reply does not revive an older success. The summary keeps
  FedEx's clock of the delivery, else of the newest scan, as its last update: FedEx can answer
  a delivered parcel with no scan listed, and browser recognition counts an answer only with a
  date, which also tells it from an earlier shipment under a reused number.
- A captured 403 gets one more browser read within the same budget. The service discards
  the refused context, so the second read starts a fresh one, and Akamai's 403 is
  intermittent. A 401 or a challenged page is not repeated, and neither is the 403 when less
  than 15 s of the budget is left: a read takes 10 to 20 s, so a short recognition budget
  would only spend the rest of the caller's time on an abort.
- Other captured errors: 429 is `RateLimitedError` with its `Retry-After`; 5xx is
  `UpstreamHttpError`; any other 4xx, including 404, is a `TransportError`, never
  not-found.
- A 403 is Akamai's HTML `Access Denied` page; an accepted reply is JSON from the API
  gateway. Chrome reports the 403 to Playwright as `net::ERR_FAILED` because the denial has
  no CORS header; read the status from the network events. Both datacenter and residential IPs get a mix of the two, so it is not a fixed IP
  ban.
- The rendered page is read only to spot a challenge. Its "can't find that tracking number"
  notice appears both for unknown numbers and for refused API calls, so it never means
  not-found.
- An empty `packages` array or `TRACKING.TRACKINGNUMBER.NOTFOUND` error returns an unlocated
  `unknown`. The coded error can echo the number with a default status and an empty scan;
  its placeholders never establish movement or identify FedEx as the carrier.
- A status of movement without any scan, which no earlier reply of the same lookup fills, is
  inconclusive: FedEx has answered "On the way" without scans for a shipment it held only a
  label for, then "Label created" again. A scan-less status before movement stays a summary.
- A recipient-gated shipment (`TRACKING.AUTHORIZATION.ERROR`) raises `InputRequiredError`
  instead of retrying a verification the adapter cannot supply.
- Results bind strictly to `trackingNbr`. FedEx reuses numbers and lists every shipment it
  keeps under one, each with its own opaque qualifier. The one with activity in the last 60
  days is read when every other one ended over 180 days ago; when all of them ended that long
  ago the number has no current shipment yet, a retryable unknown. Any other set of matches
  is refused, since picking one risks another recipient's parcel.
- Opt-in browser recognition uses the same lookup and requires dated shipment activity.
  It returns the history with its confirmation so callers can reuse it after identification.
- Status uses `keyStatusCD` / scan `statusCD` first, then substring matches on the prose. A
  `DL` code is terminal and outranks the wording. A summary whose code and wording name no stage,
  such as "We have your package" beside an "In FedEx possession" scan, takes the newest scan's;
  stored as a row, that summary is a gap in the status map. A scan's `provider_code` is its code, the
  page's `statusCD` or the API's `eventType`, which share one vocabulary. The app's review
  (`statusMap`) reads that code first, then the wording, as the parser does; a scan stored
  without a code is staged by its wording. The code is not part of a stored scan's identity,
  which the app keys on its time, place and wording.
- `DY` (delayed) and `SE` (shipment exception) are exceptions, except while the newest scan is
  a pickup "received after FedEx cutoff", or a drop-off (`DO`) "received after final location
  pickup", and the wording names no problem. FedEx flags such a parcel, which leaves on the next
  business day, with either code, so it reads as picked up. Under the page's status "Delivery
  updated", `DY` marks a delivery date FedEx moved and has no scan of its own: unless the details
  name a problem, the newest scan's stage stands.
- `DE` (delivery exception) is a failed attempt, except when its wording asks for a later delivery
  day ("Future delivery requested", "A request was made to change this delivery date"): nobody
  tried to deliver, so the scan is in transit and the parcel keeps its newest scan's stage, in
  transit at most. A parcel rerouted or handed to an agent under `DE` goes on in transit too, and one
  held at the facility for papers, a payment or an inspection is an exception.
- The scan codes and their details follow Appendix Q of FedEx's [Web Services developer
  guide](https://web.archive.org/web/20211004104757/https://www.fedex.com/us/developer/downloads/pdfs/2021/FedEx_WebServices_DevelopersGuide_v2021.pdf).
  `TR` "Delivered to interline carrier" is a hand-over to another airline, not a delivery.
- `RS` (returning package to shipper) starts the way back: the movements after it are the return
  under way, an `exception`, and the delivery after it, or a `DL` that says "Package returned to
  shipper", is `returned`.
- Hold at location: `HL` and `HP` (FedEx's "Ready for pickup (Hold at Location)") are
  `ready_for_pickup`; `RR` (delivery option requested) and `HA` (hold accepted) stay in
  transit, and an `RR` after the delivery moves nothing. A hold for a problem, such as clearance or a wrong address, carries another code
  and stays an exception. An `OD` scan of a parcel on its way to the hold location stays out
  for delivery, although the page labels it "Heading to pickup location".
- A parcel that goes back or is ready for pickup has no estimate, whatever day the reply names.
- While the parcel is ready for pickup, `pickup_point` is `halCmpnyName` on the first line,
  then `halAddress`: its street lines, and "City, ST 12345" or, without a state or province,
  "postcode city". Without a street or town it is the name alone; without a name, or for a
  residential hold address, there is none. A delivered parcel has none, collected there or not.
- Ground Economy can hand a parcel to the U.S. Postal Service for the last leg. Once a scan
  shows USPS has it (accepted by, at, with or delivered by the U.S. Postal Service, with no
  "not" before it), the result names `usps` as `delivery_carrier` and the USPS package number
  the scan names as `delivery_tracking_number`. Without a named number, only a 20-digit
  Ground Economy number whose check digit passes gets one: itself with `92` in front. A 12-
  or 15-digit number, or a 20-digit one whose check fails, gets a partner only when a scan
  names the USPS number. Most Ground Economy parcels say instead that FedEx Ground delivers
  them, and name no partner.
- The page names the partner that delivers other parcels in `lastMileOptimizationInformation`, on the
  package or in its `additionalInformation`, with the number it tracks them under, as InPost's for a parcel into the United Kingdom. A
  partner the catalog has becomes `delivery_carrier` and `delivery_tracking_number`. FedEx's
  estimate stays its own service's day, which the partner can beat.
- Delivered scans keep FedEx's line, which names the signatory. The signatory comes from
  `receivedByNm` on the page and `deliveryDetails` in the API. The recipient's name and
  address come from `recipientName` and `recipientAddress` on the page, which often gives
  only `recipientCity`, and from `recipientInformation` in the API, or its
  `actualDeliveryAddress` when that has no address. The destination is the recipient's
  country: `recipientCntryCD` on the page, the address's `countryCode` in the API.
- Where a delivered parcel was handed over ("Receptionist/Front Desk") is `delivery_note`: `delToDesc` on
  the page, `locationDescription` in the API.
- While a parcel is out for delivery, the page's `driverName` is `courier_name`: FedEx gives the first name alone.
- The sender is the shipping company alone, `shipperCmpnyName` or `companyName`: people a parcel is shared
  with see it, so the person FedEx names beside it, their telephone and their address stay out. The service,
  weight and size are the page's "shipment facts". The weight of a shipment of several parcels
  (`totalKgsWgt` beside `totalPieces`) is not one parcel's.
- Scan times come from `date` + `time` + `gmtOffset`. FedEx sends its pickup (`PU`) with a
  00:00:00 time and no offset. That scan keeps its day in `local_time`, and in
  `last_update_local` when it is the newest, instead of an invented midnight. It sorts by the
  span its day could cover, from UTC+14 to UTC−12, and in FedEx's own order where that span
  overlaps other scans, except that it goes above the shipper's data sent that day: FedEx lists
  it at midnight, below the label it follows. Any other scan without a usable triple keeps no time rather than a
  guessed zone.
- The result's `timezone` is the zone of the place of its day-dated scans, when they share one
  that keeps a single clock. A host starts such a day there; the catalog's UTC would start a US
  pickup on the evening before.
- FedEx enters some transit scans at their planned time, before they happen. A scan dated
  more than five minutes after the lookup is held back until it is due (`plannedScans`).
  FedEx can also date its pickup by a day still to come, above scans that already moved the
  parcel: it shows once that day begins on the clock of its place.
- A pickup listed after a scan that moved the parcel, hours after it left its origin for instance,
  is a late record: `in_transit`, not a second acceptance.
- "Package available for clearance" is customs, unless FedEx already listed the import's release: the
  parcel then goes on. An incorrect address found before any round is an exception, not a failed
  delivery.
- FedEx labels a scan it records after a clock change with the offset its place has kept since,
  even when the scan came before: a hub's departure the evening before October's change came
  as +01:00 beside the +02:00 of scans recorded in time. When a scan's place keeps one clock
  (its country's, or its US state's or Canadian province's) and its label is that clock's offset
  at the lookup but not at the scan, the scan is read on that clock at its own date. Spain,
  Portugal and the states and provinces split between zones keep FedEx's label. A scan read
  this way takes over the row an earlier release stored with FedEx's label.
- Of a shipment months old FedEx can keep the delivery alone, on the wall clock of its place with `+00:00`
  for its offset. In a country none of whose clocks is on UTC that day, the scan and the delivery are read
  on the place's own clock: its state's or country's, else its town's. A town the place reader doesn't know
  keeps the wall clock without an offset.

## Mobile API lead

The official [FedEx Mobile APK](https://play.google.com/store/apps/details?id=com.fedex.ida.android)
uses the same `POST https://api.fedex.com/track/v2/shipments` route. Guest application
tokens come from `/auth/oauth/v2/token` with `client_credentials` and `scope=oob`.
The native request adds `x-clientid: ANDR`, `X-experienceid: MOBI`, version/locale
headers and `X-acf-sensor-data` from the bundled Akamai SDK.

Obtaining the mobile token does not clear tracking protection: ordinary HTTP with
the app's request body and mobile headers still receives an HTML 403. Mobile
application identifiers and issued tokens stay outside the repository.

## Rejected approaches

- Plain HTTP to the tracking API, with or without the page's cookies, headers and OAuth
  token: 403. The token endpoint is open; the data endpoint is bot-gated.
- Legacy `trackingCal/track`: 403 for non-browser clients; its `api.ecom.fedex.com` route
  answers 404.
- Copying cookies into a fresh browser context: acceptance does not carry over, while the
  original context keeps working. Hence the retained session in TRAWL.
- Retries in the same context after a 403, at once or 10 s later: replies carry no
  `Retry-After`, and retries did not recover.
- Other browsers on a datacenter address: stock headless Chrome gets FedEx's `System Down`
  shell before the form loads; headful Chrome loads the form but its tracking POST gets the
  same 403. Extra waits and pointer or Enter events don't change the outcome. On a
  residential address headful Chrome is accepted: the `browser` step.
- Public Akamai tooling ([`infecting/akamai`](https://github.com/infecting/akamai),
  [`OXDBXKXO/akamai-toolkit`](https://github.com/OXDBXKXO/akamai-toolkit),
  [`markswendsen-code/mcp-fedex`](https://github.com/markswendsen-code/mcp-fedex)) targets
  older sensor versions or the login flow, or never checks the tracking API reply itself.
- TNT's shipment API (`www.tnt.com/api/v3/shipment`) answers plain HTTP, but for a FedEx
  number only with a not-found that points to FedEx's tracker, so it cannot confirm a
  FedEx parcel.

## Limitations

- Cold browser sessions often get 403, and a retained session can lose acceptance at any
  time.
- A guest's reply gives the service, the weight and mostly the size, but leaves the shipper's company empty.
- `exceptionReason` and `exceptionAction`, why a parcel waits and what the shipper or importer has to do about it, are its
  `waiting_reason`. The official API's reply gives the reason in its scans, and no `waiting_reason`.
- "Direct" and "Adult Signature Required" set `signature_required`; "Indirect" also takes a neighbour's.
- The API parser and its fixture follow FedEx's published Track API schema.
- The anonymous reply carries the hold-location fields, but no held parcel's reply has been
  captured, so their parsing follows the page bundle. For a hold arranged after shipping
  (exception codes `A12`, `A13`, `015`) FedEx's page shows a guest only the town; if the reply
  leaves out the name or street, `pickup_point` falls back as above.

## Testing

`npm run test:carriers:live -- carriers/fedex` with `FEDEX_LIVE_TRACKING_NUMBER` and
`FLARESOLVERR_URL` set tracks it through the browser; with `FEDEX_API_KEY` and
`FEDEX_SECRET_KEY` instead, through the API alone; with `FEDEX_BROWSER_WS_ENDPOINT` instead,
through the private Chrome alone. The missing-browser check runs without any of them.

Optional independent workers behind proxies can take the qualifying second browser
attempt; the first attempt keeps the original route unless `FEDEX_FIRST_ROUTE=datacenter`
(the tracker's `firstRoute`) sends it to the datacenter worker as well; an unknown value is read as
`default`, with one warning. FedEx challenges
an address in spells that follow neither its request rate nor the hour, so a deployment
whose own address is often challenged can keep it out of FedEx lookups. A worker serves
one lookup per browser it keeps warm and answers 503 with `Retry-After` while every one is
busy; the lookup waits for one while at least 15 seconds of its budget would remain. Custom adapter hosts supply them
as `environment.trawlRoutes["fedex-residential"]` and `["fedex-datacenter"]`; the facade
constructs them from `FEDEX_RESIDENTIAL_TRAWL_URL` and `FEDEX_DATACENTER_TRAWL_URL`, and
the carrier never constructs a browser service itself. A worker never adds an attempt: the
attempt count, total deadline, whole-number checks and provider fallback remain unchanged.
Step telemetry records the selected route (`default`, `datacenter` or `residential`) and
whether dated history came back. A retry over IPv6 alone recovered fewer histories than
the original route, so no such route is offered.

With the residential worker alone, `FEDEX_RESIDENTIAL_RETRY_PERCENT` selects its share of
those attempts, defaulting to half, which a value that is no number from 0 to 100 also gets,
with one warning; the rest keep the original retry route. Once the
datacenter worker is configured, the original route takes no retry. Every retry goes to
the datacenter worker, unless the host keeps a trial: `FEDEX_RETRY_TRIAL` names it and
`environment.retryTrialStores["fedex-retry"]` keeps it, so its limits hold across restarts and
across processes sharing the store. While it runs, a biased coin (two chances in three for the
route behind) assigns each retry to the datacenter or residential worker, without regard to
outcomes. The residential route stops at the first of `FEDEX_RETRY_TRIAL_ATTEMPTS` attempts
(100), `FEDEX_RETRY_TRIAL_RESIDENTIAL_BYTES` (250,000,000) or `FEDEX_RETRY_TRIAL_HOURS` from
its first attempt (48); every retry after that goes to the datacenter worker, and the store
keeps the end, so a later process or a lower settlement does not open it again.

The residential budget is a reservation, not an estimate. Before a residential attempt
starts, the store must save its reservation, `FEDEX_RETRY_TRIAL_ALLOWANCE_BYTES`
(10,000,000) plus `FEDEX_RETRY_TRIAL_MARGIN_BYTES` (1,000,000), in one atomic step that
refuses it once the charges and the new reservation would pass the cap, and while another
residential attempt younger than three minutes is unsettled. A store that fails or answers
after a quarter of the lookup's budget (three seconds at most) sends the retry to the
datacenter worker, a reservation answered too late is saved as `not_started` (no sample, no
charge), and a failed call keeps residential closed for a minute. Each trial
attempt, on either route, gives the worker its id and allowance: the worker carries no more
than the allowance and nothing once it has replied. An attempt is charged the bytes its
worker reported under that lease plus the margin; one cut at its allowance, without a proof
naming its lease, or lost, keeps the whole reservation or more. The margin covers data in
flight when the worker closes the tunnels and the gateway's own exchanges.
`fedexRetryTrial(env, store)` returns the trial with its snapshot: per-route attempts, dated
histories, outcomes and bytes, the charged and still reserved residential bytes, and when
and why it ended. Another `FEDEX_RETRY_TRIAL` name starts a new trial.

Each worker requires `FEDEX_RETRY_PROXY_URL`, names its route in `FEDEX_RETRY_ROUTE`,
tunnels every browser connection through its authenticated gateway without direct
fallback, and attests page and API tunnels; a reply without that proof, or from the other
route, is a transport failure (`datacenter_unverified`, `residential_unverified`). The
exit's IP family remains unknown. A list of gateways gives each new browser context the one
fewest live contexts use. A gateway that refuses the login (407), as an exit dropped from the
account's list does, is set aside for an hour unless every gateway is, and the worker's
`fedex.gateway-refusal` log names a refusing gateway by its position in the list, never by its
address or login. Accepted sessions retain their original proxy context;
rejected contexts are discarded. A context opens tunnels only while a lookup runs under its
lease, so it carries nothing between lookups. Tunnel bytes count both directions and include
browser dependencies; a lookup's are reported with its lease, and the worker's private
`/metrics` counter includes those bytes too. None of these counts is the provider's bill.
