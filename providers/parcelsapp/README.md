# ParcelsApp

Second universal provider. It often returns fuller histories than Ship24, especially
destination legs, and is the only provider that uses the parcel's stored delivery
postcode. Persisted provider name: `ParcelsApp`. Link shown to users:
`https://parcelsapp.com/en/tracking/{number}`.

## How it works

All steps share a 45 s budget. The router reserves the same amount, and a shorter caller
deadline still wins.

1. `direct`: [http.ts](http.ts) opens the number's tracking page
   (`https://parcelsapp.com/en/tracking/<number>`, at most 10 s and 1 MB) for the ticket it
   issues, then sends one form-encoded anonymous
   `POST https://parcelsapp.com/api/v2/parcels`. Both share the lookup's budget, because cold
   lookups aggregate on demand (later requests hit ParcelsApp's cache): for a number it has no
   data for, ParcelsApp asks each candidate carrier and can answer after 30 s. The reply is
   capped at 2 MB.
   It uses no cache or redirects, and no cookie but the anonymous session the page opens, which
   goes with its ticket for that one lookup. A stored postcode goes in
   `extra[zipcode]`, trimmed, with leading zeros, spaces and letters kept. When the host
   offers a `datacenter` egress pool, one of its egresses reads the lookup whole, the page
   within 10 s and then the API with the page's ticket, as a visitor's browser does from one
   address. The egress that waited longest takes the next lookup. ParcelsApp refuses an
   address for hours once it drew about forty answers without data in half an hour, so an
   egress that drew 24 of them in 30 minutes only fetches pages until the window moves on,
   and the lookup's own route asks the API with its ticket: the API takes a ticket fetched
   from another network. The lookup's own route also asks, with the same ticket, when the
   API refuses the egress (a bare `NO_DATA`, `IP_BLOCKED`, `TICKET`, `RELOAD`, HTTP 403 or
   429) or the egress fails the request. An egress the API refused rests for 6 hours, the
   length of the refusal production met, and one that failed a page or a request for 5
   minutes; while every egress rests, lookups read as without the pool. A page the egress
   fails or brings without a ticket, and a ticket the API refuses on the lookup's own route,
   leave the lookup to its own route for both. A process keeps each egress's turns and
   rests for all its lookups; a restart forgets them.
2. `retry`: after a network failure or cut-off body, one more direct attempt after 2 s,
   with the same input. The public frontend retries the same way, within the remaining
   budget. The retry is skipped if the backoff does not fit. Two network failures end the
   lookup without a browser. A request ParcelsApp holds to the end of the budget ends the
   lookup: a request sent again waits for the same aggregation.
3. `trawl`: on a challenge (`RELOAD`, or `TICKET` for a ticket it did not accept, after
   which the website fetches a new one and then reloads) or schema drift, TRAWL
   (`FLARESOLVERR_URL`) loads the tracking page (`skipHttp`, up to tier 3) and captures
   `/api/v2/parcels` replies with a 15 s settle window. Bodies are parsed newest first, skipping polling replies
   and other shipments. If no body is readable, the rendered event list
   (`.tracking-info .parcel .events > .event`) is parsed instead.
   For a number it has no data for, ParcelsApp renders its empty view
   (`.tracking-info.empty`), which leaves out the number, so no captured reply can be
   bound to it. With the page's own `NO_DATA` or `NO_TRACKER` that is no history, as on
   the direct step; without either it is inconclusive. A captured refusal (below), a postcode
   asked for or a carrier out of reach stays that answer unless the page renders a history.

Other outcomes:

- HTTP errors on the direct step. A 429 or 5xx keeps its status and `Retry-After` and gets
  no browser attempt.
- `NO_DATA`, `NO_TRACKER` and empty histories are inconclusive, not proof that the
  shipment does not exist. They end the lookup. ParcelsApp's `NO_DATA` for a number also
  lists the carriers and services it checked.
- A bare `{"error":"NO_DATA"}`, with nothing else, is ParcelsApp refusing the request, not
  an answer about the number. It is inconclusive (reason `guest_refused`), is not read as
  no history, and gets no browser attempt: the tracking page gets the same refusal.
  `IP_BLOCKED`, the website's block of the requesting network, is read the same way.
  Requests from some data-centre networks get these refusals whatever they send, the
  ticket included, in a browser as well. A consumer whose address is refused can route
  `parcelsapp.com` through another exit, or offer a `datacenter` pool of addresses that
  are not: a pool may hold refused ones, which rest after their first lookup. A refusal over
  HTTP is the answer on the lookup's own route, the last asked. Its message names the answer,
  the route of the page whose ticket the API refused, and what it refused before on an
  egress. The step's record carries the route the API was last asked on as `networkRoute`:
  `datacenter` for an egress, `default` for the lookup's own route.
- `DOWN`, `BUSY`, `PARSER`, `CAPTCHA` and `MAINTENANCE` mean ParcelsApp's own lookup at
  the carrier failed: its page says the carrier's website is down, busy, unreadable,
  refusing automated tracking or under maintenance. They are inconclusive (reason
  `carrier_unavailable`) and end the lookup without a browser attempt, which would ask the
  same lookup. They say nothing about the shipment or ParcelsApp's other carriers.
- An error code the adapter does not know is a schema failure that names the code.
- A reply whose only state is ParcelsApp's own check of the number's form, "One digit is
  missing from the tracking number." with no carrier or place, is an invalid input: the
  number as typed cannot be found, and it is no scan.
- Its check of the number against the length of a carrier it guessed, "You made a typo when
  entering the number. One more digit is needed, there must be 10 digits." or "There is a
  mistake in the tracking number. … Colissimo tracking ID must have 13 characters", is no scan
  under any carrier and is left out. A reply with nothing else has no usable events, which is
  inconclusive: the length is the guessed carrier's, so it says nothing of the parcel.
- A reply that only asks for a postcode raises `input_required`. Browser recovery cannot
  submit a postcode and never retries a known input gate. A gate row names the carrier
  asking, as a scan does (`states[].carrier`); when every gate names the same one and it
  maps to a catalog carrier, the error's `carrier` gives that id.

## Request construction

Built from the site's tracking bundle (`packs/js/application-….js`; the
`assets/application-….js` bundle only holds jQuery and UI code):

- `trackingId`: each ASCII character shifted by 76 modulo 126, URI-encoded, then
  form-encoded again.
- Fixed fields: `carrier=Auto-Detect`, `language=en`, `country=Unknown`,
  `platform=web-desktop`, `wd=false`, `c=true`, `p=5`, `l=3`.
- `se`: a browser telemetry string (screen and document sizes, visibility, navigator and
  WebGL properties, base64 host and call stack), followed by the telemetry length, the
  number's length, and the unsigned MurmurHash2
  (seed 978) of `encodeURIComponent(number) + telemetry`. The adapter sends one fixed
  telemetry profile, whose inner window (third field) fits inside its outer window (first
  field). Without the trailing checksum tuple the API returns `RELOAD`.
  The stack is the one the bundle's trap on `document.querySelector` keeps, `Error: DOWN` and
  its calls, naming the tracking bundle the lookup's own page loads: ParcelsApp refuses
  `undefined`, which its bundle sends when the trap never ran.
- Headers: `Accept-Language`, jQuery's JSON `Accept`
  (`application/json, text/javascript, */*; q=0.01`), a desktop Chrome `User-Agent` whose
  major version follows Chrome's stable releases, every two weeks from Chrome 160 with a pause
  around each new year ([schedule](https://chromiumdash.appspot.com/schedule)), the client
  hints Chrome on a Mac sends for that version (`Sec-CH-UA`, with Chrome's GREASE brand and
  brand order, `Sec-CH-UA-Mobile` and `Sec-CH-UA-Platform`), and Chrome's fetch metadata: a navigation for the page (`Sec-Fetch-Site: none`, `Sec-Fetch-Mode: navigate`,
  `Sec-Fetch-User: ?1`, `Sec-Fetch-Dest: document`) and the page's own request for the API
  (`Sec-Fetch-Site: same-origin`, `Sec-Fetch-Mode: cors`, `Sec-Fetch-Dest: empty`).
- `pt`: the ticket the tracking page sets as `window.parcelsTicket`, read from a plain GET of
  that page, with `ptv=1`. ParcelsApp signs it for the requesting network and the time it
  was issued, so it is fetched for each lookup and never stored. Without it the API answers
  a bare `NO_DATA` (a browser session gets `RELOAD`).
- `Cookie`: the page's `_parcel_session`, which the API asks for beside the ticket. It is
  anonymous, opened by each page and never stored.
- A stored postcode uses `extra[zipcode]`.
- `s2`: the bundle's sensor, dot-separated browser readings (`v2`, webdriver checks, the
  Chrome brand and platform, focus, input counts, images and fonts, what the page loaded
  (style sheets, resources, advertising slots, first paint), connection timings,
  cores and memory, pixel ratio and window position, then the renderer class and window
  sizes it reads back from `se`), then `.~` and the base-36 FNV-1a of the ticket's nonce
  (the third field of its signed part) followed by the readings. The adapter sends fixed
  readings for the telemetry profile and the Chrome version it names, with nothing typed or
  scrolled, and signs them with each ticket's nonce.

ParcelsApp refuses, with a bare `NO_DATA`, a request without the sensor, the session cookie or a
telemetry stack, a window larger inside than outside, a request without `Accept-Language`,
that `Accept`, the client hints or the API request's fetch metadata, and a `User-Agent` that
names no browser or an outdated Chrome. A fixed version would age into a refusal, so the adapter names the
version Chrome has reached. Chrome's TLS fingerprint is not required.
The detected-carrier (`extra[detectedSlugs]`) and CSRF fields the page also sends are not
required.

`se` and `s2` are public checksums and the ticket is issued to every visitor of the page, so
Node alone is enough. The browser step exists for future protocol changes. ParcelsApp adds to
what it asks for without notice, and an outdated request gets the same bare `NO_DATA` on every
network at once: compare it with the request Chrome sends from the same address.

## Parsing

- API scans retain their reported location. Chronopost's delivery-service label in that
  field is excluded because it names a service, not a place, and so are Posti's "ULKOMAILLA"
  ("abroad") and China Post's "目的国" ("destination country"). A Post Office branch's postcode, which Royal Mail appends in brackets and
  ParcelsApp copies, is left out, as Royal Mail's own adapter does, and so is the "Country"
  label ParcelsApp translates from Correios Brazil's "País" before a unit abroad, and the
  eight-digit code of the China Post office after a town. A town given again as its region
  before its country's code, between spaces ("Example Example Gb"), is read once; the code
  stays as given, since the same letters name a province or state when the region is left out.
  A town listed under its full repeated name in that country, such as Wagga Wagga, keeps both words.
  A repeat without a place keeps the location another copy of the same scan reported.
- When the rows come from several carriers, each names the one ParcelsApp files it under
  (`reporting_carrier`). ParcelsApp can file another parcel's trip under a number, a YunExpress
  parcel's beside the notice DHL Paket gave it, and a carrier's partial answer takes no rows another
  carrier reported. Rows of one carrier name none, whichever carriers the reply lists beside it.
- Identity: the API reply does not echo the number, so a direct result is bound to the
  single POST that sent it. A different `correctId` is rejected as an unverified alias.
  A browser capture must render exactly one matching `Tracking number` row in the result
  table. The requested URL is not proof, because the page can render another shipment or
  an empty result for it.
- Times: `states[].date` is the scan's local clock, labelled as UTC or shifted into a
  wrong offset (a DPD scan at 14:05+02:00 comes back as `14:05+00:00`). The adapter
  keeps the UTC digits and re-reads them in the first zone it finds:
  1. the home clock of a network ParcelsApp names its own way (see Home clocks below),
     else the catalog zone of the scan's carrier (`carriers[state.carrier]`), unless it is
     UTC or CTT's, whose sites name their own clock (see CTT below), or FedEx International
     Connect's ("FedEx Cross Border"), whose London clock is only its British hub's: its
     tracker writes each scan on the clock of the hub that made it;
  2. the country at the end of `location`, past a trailing postcode ("Example Town,
     Denmark, 4600") or by the code FedEx writes before one, after a town and its region
     ("EXAMPLE TOWN, RR, IT 12345", a French département by its number), or the country the location reports once its "Country"
     label or a posting office's postcode alone ("PL99999") is read, if `COUNTRY_ZONES`
     ([core/time](../../core/time/index.ts)) gives it a single clock, else, for the North American scans of a few carriers, their state's
     or province's zone (see North American scans below), or for a scan in Australia, the
     zone of the state or state capital it names ("EXAMPLE TOWN NSW 2000", "SYDNEY EMS");
  3. the country that name ends with, after a catalog carrier or brand ("DPD UK",
     "GLS Italy", "DHL Parcel Netherlands"), if that country has a single clock. It comes
     after the location because the name can be a branch, not the scan's place
     ("Cainiao (China)" scanning in Spain). When the number's depot range picks another
     network of the brand, that network's zone replaces it: a DPD UK number filed under
     "DPD France" is on London time, as DPD UK's page, Ship24 and 17TRACK show. The lookup's
     `carrier` does so too when it belongs to DPD only by a DPD name ("DPD Brazil" for Jadlog),
     whose numbers no depot range picks: DPD's networks answer for each other, and ParcelsApp
     names "DPD France" for a Jadlog parcel's scans, which carry Jadlog's São Paulo digits.
     DPD Portugal's own scans, which come in capitals ("HUB PASSAGE"), keep Lisbon time on a
     parcel DPD Germany labelled. A
     few networks named without a country have their home country's clock here (Home clocks
     below);
  4. for a bare brand or brand group ("DPD Group", "GLS", "Hermes") on a scan with no
     location, the zone of that brand's catalog carriers, if every one of them reads the
     digits as the same instant, else the zone the network that labelled the parcel shares
     with the parcel's destination and, where the brand has a network, its origin (Brand
     zones below);
  5. the zone routing passes for the parcel.

  Steps 3 and 5 only guess where the scan was. A `location` ending with any other country,
  by ISO code or by name in English, German, French, Italian, Spanish, Dutch or Portuguese ("Example
  City, CA, US", "Example City, Brazil"), rules them out and the scan stays as
  labeled, or keeps its wall clock (below). Canada Post's "USA", 4PX's "US 12345" and
  Orange Connex's "United States of America" and "People's Republic of China" name the US
  and China too; the last also places a scan on China time in step 2. "Hong Kong", which
  is not the name Intl gives it, places a scan on Hong Kong time (2026-10-11): Dealer
  Send's and Japan Post's there have the digits Cainiao dates +08:00, and 4PX's those of
  4PX's page. A location that names no country ("Example Hub", "Toronto, ON") rules
  out nothing but step 5's zone outside the US and Canada, on a parcel bound there, where it names
  a state or province for certain ("Example Town, NY", "EXAMPLE CITY, ILLINOIS"). Step 4 only reads
  scans without a location. A country added to `COUNTRY_ZONES`, or a country name newly read
  (by `countryCode` or here), therefore moves the stored scans located in it, as a changed
  catalog `timezone` moves its carrier's, and so their event ids. So does a reported name
  newly mapped to a catalog carrier on a local clock (`NAME_ALIASES` in
  [hints.ts](../../core/catalog/hints.ts)), for the scans under that name. See Limitations
  for what that does to stored rows.

  A network that no step places, whose scans other carriers copy at the same digits and
  wording on one shared zone, takes that zone, so each scan stays one with its copies.
  A scan that only steps 3 to 5 date, or none, takes the zone of another carrier's scan
  at the same digits and place (the location's first part) that its place dates: Saudi
  Post's copy of a departure from Sydney, in SPL's words at its office "SYDNEY", has the
  digits of EMS's at "Sydney". Copies on different clocks give none.

  With no zone, an offset is taken as given, which for the carriers whose dates are never
  instants (Wall clocks below) is only the last guess.
  A location that states the scan's offset after its country, as Morning Global writes its
  places ("IL (UTC+2)"), dates the digits at that offset before any step, unless the country's
  single clock had another offset then, and shows the country's code, as Morning Global's tracker does.
  A scan read on a zone names it in `time_zone`, and in `time_zone_basis` the step that
  chose it: `place` (step 2), `neighbour` (a copy or a borrowed zone), `destination` (a known
  clock in the destination) or `carrier` (the others). One that keeps ParcelsApp's UTC label
  because nothing placed it says `label`; a carrier's instant or offset says neither. Steps 3 and 4 choose a zone only:
  `carrierIdFromName` still treats these brands as ambiguous, so discovery and routing
  are unchanged.

  A scan with no location that only step 5 or the label dates, and that comes out more
  than an hour after the read, is on another clock: a Cainiao step on China's wall clock,
  read on EcoScooting's UTC, came out hours ahead. It is left out until a read catches up
  with it, in the rendered page too. A scan that its carrier's clock or its place dates
  keeps its time, so that a wrong clock there still shows.

  Four kinds of scan with no zone keep their wall clock in `local_time` instead, with no
  instant. One names no carrier, or a network that
  neither the catalog nor the tables here know ("Example Parcel Co"): nothing says its
  label is an instant. Another names a bare brand whose catalog networks all keep local
  clocks ("DPD Group", "GLS"; Brand zones below): its label is the wall clock of whichever
  network scanned it. The third is at a US military post office ("Fpo, AE", "APO AP
  96001"), which names no country: AE there is the Armed Forces Europe, not the Emirates,
  and the base can be anywhere in its region, so no guess and no zone of the scans around
  it fits. The fourth is at an office of exchange in the US, Canada or Australia that no
  scan of its network placed there dates: it is on its port of entry's clock (Wall clocks
  below). Each stays a scan: as the latest one it sets the stage with `last_update` null,
  and it moves no freshness watermark. Another carrier's acceptance is a hand-over to it
  once a different carrier moved the parcel before. A wall clock is later than a move by
  more than a day, or as soon as it would sort above a dated one. YunExpress's "Arrived at
  origin facility", as the first of its scans to move the parcel, is its acceptance, as in
  YunExpress's adapter: a parcel its sender brings to that facility has no pick-up.
  Planzer's "Delivered" within two minutes after its "Ready for pickup" is its driver leaving the parcel at the point:
  the collection has a row of its own, days later.
- A state with no `date` (an Asendia Spain leg listed after dated US scans), or with an
  offset-less date that no zone resolves, but for the scans above that keep their wall
  clock, has no instant. It is skipped and counted in `undated_event_count`, so it never
  becomes the latest scan, sets the stage or `last_update`, or moves the freshness
  watermark. A malformed date still fails the reply.
- A DPD state at 1 January 00:00 has a placeholder for a date, and is counted the same way.
  ParcelsApp relays the steps of DPD's progress bar ("Package on the way") and gives the first
  day of the current year to those DPD leaves undated: months before the parcel's scans, or, in
  January, among or after them. Another network's state at that minute is one when it lies more
  than 60 days before every other dated scan; a real scan lies among the scans of the turn of
  the year and keeps its date. So does a reply with no other dated scan to compare with.
- FedEx's pickup ("Picked Up") at 00:00 keeps its day in `local_time`, with no time:
  FedEx's own feed sends that step with a date, a 00:00:00 time and no offset, and every
  other scan with its offset and time. Read at midnight on the pickup's clock, it took a
  time FedEx never gives. It stays a scan, so when it is the latest one `last_update` is
  null. BRT's "FOR DELIVERY" at 00:00 keeps its day the same way: BRT's page gives that
  step a date and no time. So do USPS's pre-shipment notice and its place-less "In Transit
  to Next Facility", which USPS dates by the day alone: read on the clock of a placed scan
  near them, they came at a US midnight. So does a shipping partner's step filed under UPS
  or USPS ("Departed Shipping Partner Facility, EXAMPLE CITY, CA 12345"), which UPS's own
  lookup dates to the minute that morning. A pickup at another time, another FedEx, BRT,
  UPS or USPS scan at 00:00 and other carriers' midnight scans keep their instants. A round or a
  delivery dated so is left out when a timed scan of another network shows the same stage that
  day, as DPD Germany's "Parcel out for delivery" does BRT's "FOR DELIVERY" on a parcel BRT
  hands to it: without a time, the copy has no place among that day's scans. A movement stays:
  UPS's hand-over to its partner is not USPS's arrival that day.
- A date ParcelsApp sends with no time at all ("2026-10-16"), as it has on BRT parcels
  while BRT's own tracker was down, keeps its day the same way, whatever the carrier.
- DPD's "Parcel picked up by DPD driver", which ParcelsApp gives at 00:00 with no place,
  keeps its day the same way: read at midnight, it took a time ParcelsApp does not give.
- A DHL row at 00:00 that names its own day ("… wurde am <day> … bearbeitet", "The item
  was posted on <day>.") keeps that day the same way: DHL dates such histories by the day
  alone, at German midnight, and DHL's own adapter keeps them by the day.
- A Sending row at 00:00, such as its "Arrival" at the delivering branch, keeps its day the
  same way: Sending writes midnight for a step it dates by the day alone, and Sending's own
  adapter keeps it by the day, not at a Madrid midnight.
- A network whose every scan in the reply is at 00:00, at least three of them over two
  days or more, keeps their days in `local_time` the same way. ParcelsApp writes
  Shiprocket's scans so, while Shiprocket's own tracker gives each its minute. So does a
  network whose scans, again three or more over two days or more, sit on one minute with
  whole seconds counting them one by one in the reply's order (07:00:00, 07:00:01…), as
  ParcelsApp writes CDEK's and SEUR's while CDEK's own lookup has each scan's instant. Four
  or more on one minute, each with seconds of its own, count the scans in any order, as
  ParcelsApp writes Pasarex's Spanish steps listed by day. The rendered page prints no
  seconds, so there one minute for all is enough. The day is that
  of ParcelsApp's digits, the network's clock, not the UTC day of the instant they read as.
  myBRT.it's progress bar is dated that way however few its steps: at the top of an hour,
  the seconds counting the steps. Its "Spedizione consegnata a BRT" is BRT taking the
  parcel, which BRT's own page calls its collection, not a delivery. Another network's state
  at 00:00:00 on the day of such a scan, in the same words as read and with no place, is a
  copy of it and is not read: Cainiao relays a national post's delivery so.
- A state at 00:00:00 that the reply also gives that day with a time, in the same words and
  stage, at any place and under any network, is a copy of it by its day alone and is not
  read: ParcelsApp lists Passport Shipping's steps on Evri parcels so, once at midnight and
  once to the minute, each at the place written its own way. That network's other states at
  00:00:00 keep their day in `local_time`, as does a copy whose timed twin the reply does
  not list yet.
- A scan without a place or a known clock whose digits, read as UTC, are the instant of a
  placed scan in the same words is a copy of it and is not read: a second feed of DHL
  eCommerce's American parcels gives every scan again in capitals, in UTC.
- Morocco Post's scans keep their day alone too. Barid Al-Maghrib's tracker prints a
  twelve-hour clock without AM or PM, and ParcelsApp copies it: its relay of Australia Post's
  22:21 clearance awaiting departure came at 10:21, on the sending post's day. ParcelsApp's
  English for the tracker's wordings is read by Barid Al-Maghrib's map. Such a relay on the
  day, minute and twelve-hour hour of another network's scan of the same stage, the sending
  post's own in the same reply, is that scan's copy and is not read. That scan is compared on
  its own wall clock: a scan read as an instant is taken at the offset it states or on its carrier's home clock, so
  bpost's 13:05 UTC matches the dial's 2:05. The relays name the sending post's country; a row placed in
  another country, Morocco's own dispatch for one, or in none is a scan of its own.
- DHL Express scans carry the facility's clock, whatever the label: DHL's mobile API gives
  the same clocks scan for scan, and Ship24 gives them with the facility's offset. They
  skip the steps above and take the zone the
  [DHL Express rule](../../carriers/dhl-express/clock.ts) reads from their location. A scan
  the rule cannot place is a wall
  time: it is left out and counted like an undated state. When it is the reply's latest
  scan the reply is inconclusive ("cannot place the latest DHL Express scan"), so an older
  scan does not stand in for the parcel's state and routing asks the next source. The
  rendered page prints no location, so it places none of them.
- SwiftX's dates are its sites' wall clocks: its own tracker gives each scan its site's
  offset ([SwiftX](../../carriers/swiftx/README.md)). ParcelsApp writes the site after the
  country and town, with no state ("US, EXAMPLE TOWN, EWR HUB"), or alone with its ZIP code
  ("EWR HUB 07008"), and a site the adapter lists gives its zone: read on Eastern time, the
  EWR hub's digits have to the second the instants of DHLink's copies of the same scans,
  which DHLink dates on China's clock, and
  the New Jersey warehouse's those of SwiftX's own tracker. The ORD hub, at Chicago O'Hare,
  is on Central time, where KTD's copies under the hub's town and state put the same
  digits, and so is the warehouse beside it, in Bensenville. The DFW hub and warehouses, in the Dallas and Fort Worth area and Austin, are on
  Central time too. A delivery names the recipient's
  town, or its ZIP code alone, and no site; SwiftX's tracker gives it the offset of the warehouse that sent it out,
  so it takes the newest listed site's zone before it. Other sites keep SwiftX's catalog
  zone, Pacific, in step 1. Its labels ("Shipping Label
  Created") take GMT-07:00, which its own tracker gives them in every season. The rendered
  page prints no location, so it places no site.
- On a parcel to the US, DHLink's feed can hold a partner's scan twice: its own row on
  China's clock and the partner's copy on its US wall clock, as the
  [DHLink adapter](../../carriers/dhlink/README.md) reads them. ParcelsApp files both under
  DHLink, and read on China's clock, a copy of SwiftX's label came 15 hours early. A DHLink
  scan whose US reading is the instant of another DHLink scan with the same wording is that
  copy and is dropped. So is a DHLink scan with the wording and digits of the partner's own
  row: the reply can hold SwiftX's copies of its hub scans without DHLink's rows. On SwiftX's
  own number DHLink relays SwiftX's scans at SwiftX's digits, recording them hours after their
  US reading and half a day after China's: a DHLink row under a US town and state takes that
  state's clock, and DHLink's only label row SwiftX's label clock. Its other rows keep China's.
  When the reply also files GOFO's own scans, DHLink's pickup at GOFO's hub and the clearance
  it records there have the second of GOFO's arrival and loading, and its label GOFO's label's:
  on China's clock they came 16 hours early. A DHLink row at a station GOFO dates, and its only
  label row, take GOFO's clock for them, as GOFO's adapter reads its scans.
- DHLink and Techlink relay USPS's scans of a parcel to the US at USPS's wall clock, and
  ParcelsApp files them under the line: on China's clock DHLink's copy of an acceptance came 14
  hours before DHLink's own row of it, and Techlink's copies 16 hours before USPS's own rows.
  A row in USPS's words ("Arrived at USPS Facility", "In Transit to Next Facility", "Shipping
  Label Created, USPS Awaiting Item") takes the clock of the state its place names, by its code
  or written out ("EXAMPLE CITY, Illinois Distribution Center", "EXAMPLE CITY OHIO DISTRIBUTION
  CENTER"), and keeps its wall clock without one. A label in plain words does so only where a
  state dates it: DHLink's own label, at no state, keeps China's.
- USPS's rows, and other lines' copies of them, repeat their location after their wording
  ("Departed USPS Facility, EXAMPLE CITY, KY 12345"). The place still picks their clock; the
  wording then leaves it out, as USPS's own rows do, and a row stored with it takes the shorter
  wording at the same instant.
- Xinshu's tracker writes its own rows to the second on its platform's Beijing clock and its
  partners' rows to the minute at their facility's wall clock ([Xinshu](../../carriers/xs-express/README.md)).
  ParcelsApp files them under Xinshu's slug but names it XD Express, a Melbourne courier's name,
  and read on Melbourne's clock a flight's departure came three hours before Xinshu's own row of
  it. A service whose slug is the number's own carrier at high confidence, and whose name maps to
  another carrier of no shared brand, is named as the slug's carrier. A Xinshu row to the second
  takes Beijing's clock and a row to the minute keeps its wall clock.
- WINIT relays USPS's scans at USPS's wall clock, with seconds, at a town, its state and a ZIP
  code written without a space ("EXAMPLE TOWN,NY 10001"). A WINIT row placed that way in the US or
  Canada takes its place's clock: on WINIT's Chinese clock each came 13 hours before USPS's own row
  of it. Its other rows keep China's.
- 4PX's page relays GOFO's US scans in Spanish ("Llegó al centro regional de gofo") at GOFO's
  digits to the second, with another scan's place or none. A 4PX state at the second and stage
  of a GOFO state is that copy and is not read as a scan: it came twice, on another clock than
  GOFO's. It still lends its zone to 4PX's own scans in the reply. A second of :00 can be a
  minute-only clock's, so it matches nothing. A 4PX site code the adapter knows, the country
  and the city's code ("USHOUA", its Houston operation point), places its scan in that town.
- Cainiao relays MailAmericas's scans of a parcel from China without the leg MailAmericas's page heads
  each with: "Flight" for "In transit to destination country. Flight". Such a copy, at the digits of
  MailAmericas's own row or less than a minute from them, is not read as a scan. MailAmericas's row keeps its
  leg, as [its own adapter](../../carriers/mailamericas/README.md) shows it: the line alone can say too little.
- The postal feeds, UPU's and EMS's, and the post they relay can each give the same UPU event at
  an office of exchange or import customs, in their own words and with their own place: on a
  parcel from Mexico to Colombia each such scan came two or three times at one minute. Rows of
  two sources at one instant that word one event (arrival at or departure from an office of
  exchange, presentation to import customs, a customs hold) are one scan: the post's own row,
  else the first with a place. Two events at one minute stay two scans.
- ParcelsApp can file one scan under two networks of a reply, at the same digits and in the same words:
  Bring's notice under Bring and under Yanwen, read on Oslo's clock and on Shanghai's, stood twice, seven
  hours apart. Only one copy is read: the one of the network its words name, else one with a place or an
  offset, else one on a clock of the destination, else one that claims no instant. Copies at two places are
  two scans.
- Wall clocks: the dates of USPS, Canada Post, GOFO's US scans, SpeedPAK, EMS, Cainiao,
  EcoScooting, 4PX, MailAmericas, Australia Post and FIRST LINE abroad are each scan's local clock under a label that is
  never its instant (checked 2026-10-10 scan for scan: USPS's page and the "at 8:25 am" in
  the status text ParcelsApp relays; Canada Post's own digits; GOFO's US feed, which gives
  the offsets; Orange Connex's times and offsets for SpeedPAK; the EMS office clocks
  Parcelforce and NZ Post relay; Cainiao's leg by leg, on GMT+8, +2 or +1, or for its linehaul
  out of China the clock of a partner line whose own rows give the same scans as instants, also under
  EcoScooting, whose Spanish and Portuguese scans differ by an hour; MailAmericas' older
  tracker, which gave each scan its site's offset; Australia Post's own instants). Such a scan
  skips the steps above and
  takes the first zone of:
  1. its place: the state or province (North American scans below) or the single-clock
     country its location names. Cainiao names a Russian office by its postcode alone
     ("Ru, 101000") on Russian Post's scans it relays in Russian: one in a region on Moscow's
     or Kaliningrad's clock (postcodes from 1, 2 and 3, Kaliningrad's from 236 to 238) takes it,
     as Russian Post's own rows of the same scans do;
  2. a copy: the zone of another carrier's scan at the same minute with the same wording,
     or a delivery in any words,
     that the reply places by its carrier's zone, its place or its offset, not by a guess
     (EMS's "Delivered" and Japan Post's "Final delivery" in the UK). The copy then reads
     as the same instant and merges into that scan's row. Two such scans on different
     clocks give no copy. A scan written to the minute alone, at :00, is copied by one
     that keeps its seconds: Cainiao relays YFH's scans with their seconds and no place,
     and its own tracker gives them GMT+08:00, the clock YFH's are read on;
  3. a borrowed clock, a guess: the zone of the scan of the same network just before it by
     wall clock that steps 1 or 2 place, else of the one just after it; for a scan known
     to be in the destination (Known clocks below), only of one placed there;
  4. the known clock of its network and wording, or for a scan in the destination, that
     country's single clock (Known clocks below);
  5. the zone routing passes for the parcel (step 5 above), a guess. It is the zone of the
     carrier the parcel is filed under, so it comes after the known clock: Lagos's, for a
     parcel filed under Speedaf, put Cainiao's copies 7 hours late;
  6. none: it keeps ParcelsApp's label, as it did before these steps, and reads as that
     label says, hours off unless the scan was on UTC. This last guess means no wall-clock
     scan is left without an instant, so none drops out or makes a reply inconclusive,
     but for one at a US military post office, which keeps its wall clock (above).

  A zone the scan's location rules out is skipped: a scan in "USA" takes no Canadian or
  Chinese zone. Step 3 holds when the scan happens where its neighbours do, and is hours
  off when it does not. Checked on 2026-10-10 against the carriers' own clocks: Canada
  Post's first scan and one in Chicago took the right zone, and its last two, in Montana,
  the Chicago hub's, an hour off USPS's. SpeedPAK's four took the right one, and a Chinese
  system event the US one, 14 hours off. On 2026-10-11, with the known clocks below, all
  26 scans of a 4PX parcel took 4PX's own offsets, and 27 of another's 30; the other three
  are an hour off, where the parcel or 4PX's clock changed zones around them. USPS's "In
  Transit to Next Facility" names no place and takes the clock of the scan before it, as
  [USPS's adapter](../../carriers/usps/README.md) reads it.
  Routing passes no zone for a carrier on UTC in the catalog, as these are, so step 5
  rarely applies. Step 6 is reached by Cainiao's last mile in the UK, which is on GMT, by
  Cainiao scans of unlisted wording or in a reply that names no destination, and by EMS
  scans in a reply that places none of EMS's: a cancelled export in China, and US scans
  under a Chicago postcode in a reply that names neither the US nor a state.

- Known clocks, from each carrier's own offsets. GOFO's feed dates its labels ("Shipping
  Label Created") on Pacific time wherever the parcel is injected (a Florida parcel's at
  -07:00), and GOFO Canada's on Toronto time, also for a parcel bound for British Columbia:
  read on Pacific, a Canadian label came three hours after the origin scan it followed by
  seconds. Cainiao's own feed (2026-10-11, parcels to the UK, Belgium, Spain,
  Italy, Japan, Brazil and the US) dates its origin leg on China time, from "Order
  received successfully" to "Left from departure country/region", and its return
  warehouse too. That leg includes the warehouse's own steps ("Shipment information
  received by warehouse electronically" to "Package shipped out from warehouse", with
  ParcelsApp's "Arrived at warehouse" and "Received by warehouse", which Cainiao's own
  reply dates +08:00 on a parcel routed elsewhere on another clock) and the
  origin sorting center's ("Processing at sorting center", "Departed from sorting
  center"), which AliExpress's feed dates +08:00 in mainland China and Hong Kong.
  "Carrier update" is not listed: besides its own notices, on China time, Cainiao words its
  transit sorting centers' scans that way. The seller's step before them ("Pending shipping by the seller") is on
  China time as well: read as labeled, it comes after ParcelsApp first returns it. It
  dates import customs ("Import clearance start" to "Leaving customs") and the last mile
  ("Received by local delivery company", "Out for delivery", "Delivered", and bpost's and
  CTT's wording) on the destination's clock, except the customs' start on parcels to Australia
  and New Zealand, which its feed states +08:00, and the UK's last mile, on GMT in July,
  also on a parcel whose own carrier keeps another clock: on Spring GDS's Dutch clock the
  UK's receipt came an hour before Royal Mail's own row of it.
  In a country of several clocks its import customs is on the main one, Brasília's for
  Brazil and Mexico City's for Mexico, but not in the US, where AliExpress's feed puts it
  on the port of entry's: a start it stated -05:00 came five hours early on the UTC label.
  With no scan of its network placed in the destination to borrow from, such a scan keeps
  its wall clock, as does its last mile there: on the UTC label, a delivery in Canada came
  five hours before JS Express's own row of it. Its transit hub's arrival, warehouse outbound and departure on a
  parcel to Europe ("Arrive at transit country or facility", "Parcel outbound from transit
  facility", "Depart from transit country or district") are on Central European time:
  AliExpress's feed states them +02:00 in summer and +01:00 in winter on parcels to
  Switzerland, Spain, France and Italy. So is "Arrived at linehaul office" on a parcel to
  Europe, also to the UK and Portugal, where it is the European hub's arrival; elsewhere it
  is on the destination's clock, as import customs is: a parcel to Colombia reached that
  office four minutes before MailAmericas' "Delivered by Airline" there. Its plain arrival
  in a transit country, which it also states on UTC, is not listed. A parcel
  bound for Portugal clears customs in Spain, on
  Madrid's clock: AliExpress's own "Departed from customs" and the Madrid customs broker's
  scans have the digits of Cainiao's import customs. A parcel bound for Latvia or Lithuania clears
  customs at the European hub, on Central European time: AliExpress's feed states those scans
  +01:00 in winter, and its departure from the transit country within the hour after leaving customs. EcoScooting's sorting-center sentences
  that Cainiao relays ("Your shipment has arrived at sorting center") are on Madrid's clock
  too, also for a parcel bound for Portugal. 4PX's page (two parcels to the US) dates its scans up to
  the departing flight on China time and the rest in the US. Its destination partner's
  sorting center ("Your shipment has been processed at sorting center and ready for
  shipping"), which a parcel to France reaches before any placed scan, is on the
  destination's clock. EcoScooting's own instants
  (two parcels) put its China leg on China time, its order and its Spanish sorting
  center on Madrid's, and its last mile on the destination's. MailAmericas dates its
  origin leg ("Order created", "Transit to destination country") and its Tax ID checks,
  logged with the label, on the origin's clock, and its scans from "Arrived at destination
  country" on the destination's. On a parcel from China to Colombia, the Tax ID checks
  were dated up to six hours after ParcelsApp first returned them, and come before that
  moment only on China's clock; the scans in Colombia matched Cainiao's import customs to
  the minute, and "Container reception" AliExpress's own receipt by the local delivery
  company, which states its offset. Its parcels from China on Emirates Post's numbers have
  the United Arab Emirates as the reply's origin, where they only change flights: their
  warehouse, airport and flights are on China's clock and the arrival at the hub on Dubai's,
  as AliExpress states Cainiao's copies of those rows. EMS dates its scans at the destination's office of exchange ("Arrived at
  destination import office" to "Departed from destination import office", its holds and
  import customs between) on the destination's clock, as it dates its origin leg on the
  origin's: on a parcel from the UK to South Africa they have the digits of the South
  African post's own copies, and its unplaced "Held for customs inspection" those of
  UPU's "Held by customs" at the Johannesburg office. Borrowed from the British scans
  before them, they came an hour late. In a country of several clocks the office is on the
  one most of its people live on, unless its states or provinces keep their own: on a parcel
  to Chile, EMS's rows at the Santiago office had the digits of UPU's copies there. Its last
  mile ("Out for delivery", "Delivered") at a postcode or a town is in the destination too, on
  its single clock: borrowed from the export office, a round in France went out on Beijing's
  clock before the item left the import office. FIRST LINE ("1ST") dates its scans in China and Hong Kong, and its order data
  with no place, on Beijing's clock, as 17TRACK's copies do. Its scans abroad are its
  delivery partner's, on their facility's clock, and from "Arrived at Destination Airport"
  they are in the destination: on a parcel to California, its copies of GOFO's scans had
  GOFO's digits, and read on Beijing's clock, its arrival in Los Angeles came twelve
  minutes after the flight left Shenzhen. USPS's inbound customs scans ("Inbound Out of
  Customs"), which name no place, are in the US: borrowed from its departure from the UK
  before them, a release in Los Angeles came eight hours early, before Royal Mail's copy of
  the receipt there.

  The destination is the country the reply names (`destinationCode` or `destination`),
  else the one an EcoScooting reference names ("CNPRT" for Portugal, "CNESP" for Spain).
  The origin is the country the reply names as `originCode` or `origin`.
  A scan on a fixed clock skips step 3, since its neighbours keep another clock: borrowed
  from a GOFO parcel's Florida scans, the label came 3 hours early and Cainiao's "Order
  received" 12 hours after it, where China time puts it 19 seconds after. A scan in the
  destination borrows only from a scan placed there, so 4PX's arrival in the US takes a
  US scan's clock, not that of the Chinese scan before it, and otherwise takes the
  country's single clock. In a reply that names no destination, Cainiao's and
  4PX's go through the steps like any, and EcoScooting's last mile takes Madrid's. Other
  scans of these networks with no place go through the steps like any.
- Steps 1 to 5 move the stored scans they now date, and the names read as the US or China
  above move theirs (see Limitations). A copy merged into the scan it copies leaves one row
  where there were two.
- ParcelsApp's 4PX dates are the wall clocks of 4PX's page under a UTC label, whether it keeps
  4PX's place fields, the country first ("US  NY  EXAMPLE CITY 12345", "CN", "FR"), or
  rewrites them ("United States", "Hong Kong"). Those fields are no sign of the instants of
  4PX's own feed, which read every wall clock on China time: the same parcels now come with
  the wall clocks, and reading them as such instants put scans up to 8 hours late, some
  after the lookup.
- GOFO France's dates carry real offsets ("+02:00"), the instants of GOFO France's own
  feed, and are taken as given. Other carriers' copies of the same scan (YTO's, Cirro's,
  EQuick China's) write its digits under a UTC label; a copy with the same digits and
  wording takes that offset, so it does not stand as a later or earlier scan.
- Poland Post's dates at a place, a Polish office or Poczta Polska's sender platform
  ("Electronic Sender"), carry the digits and offset of Poczta Polska's own tracker and are
  taken as given, whatever zone routing passes for a parcel filed under the line carrier
  that sent it. La Poste's scans it files at a country alone ("Country: Poland",
  "PL99999") are no office's: their UTC digits are La Poste's clock, shifted into Poland's
  offset, and are read on that country's clock. Its relays from abroad, with no place or
  at the "International Postal System", put Poland's offset on the other country's clock. Their digits are read as
  written on the partner post's clock that Poczta Polska's own adapter uses: the post that
  issued an S10 number from abroad, else a destination abroad. With neither, they are read
  as before.
- Croatia Post's dates have the digits of Hrvatska pošta's tracker under a UTC label. A
  scan at a facility abroad, named by its UPU office code, is on that facility's clock when
  the code names a country keeping one, else it keeps its wall clock, as Hrvatska pošta's
  own adapter reads it. Read on Zagreb's clock, a British office's scans came out an hour
  early. A scan without an office, which can be the destination post's, keeps its wall
  clock as there; the other scans take Zagreb's clock.
- JS Express's, ECMS's, KTD's, 360Lion's, Anjun's and Suhu's dates are the clock of each scan's place, not the China time
  of their catalog zone. JS Express's own feed gives the same digits with China's offset at
  its Chinese warehouse, the Netherlands' at Schiphol and the destination courier's at the
  courier's scans: read on China's clock, its scans at Schiphol came six hours early, and a
  landing at JFK under five hours after the flight left China. ECMS's own tracker gives
  them each facility's offset, Japan's at Narita, where China's clock put them an hour
  after ECMS's own rows. KTD files SwiftX's hub scans at SwiftX's digits under the hub's
  town and state, and on China's clock its flight from Shanghai landed in Chicago 75
  minutes after take-off. 360Lion's own tracker gives each scan its place's offset, "-3" in
  Argentina and "+8" at Pudong, under a country or airport code ("AR", "EZE"); on China's
  clock its Argentine scans came eleven hours early. Anjun's own tracker gives a Brazilian
  scan the same digits, and on China's clock ParcelsApp's copy came twelve hours before it. Suhu's tracker gives the same digits
  at `AMS`, and on China's clock its hand-over there came seven hours early. A scan in China takes Beijing's clock,
  except a JS Express flight's departure filed there, which keeps its wall clock as in JS
  Express's own adapter. A 360Lion or Suhu scan at an airport code takes the airport's clock. A
  scan elsewhere takes the clock of the US state or Canadian province its place names for
  certain, else the clock of the country it names, when its zones keep one at that moment
  (Argentina's, under several names); one with no place, only a town or a country of
  several clocks keeps its wall clock. JS Express's copies of Emile's scans, in a reply that
  holds one of Emile's own steps, are on Toronto's clock whatever depot they name, as in JS
  Express's own adapter. Its destination courier's "Data Received", filed without a place, is on
  the destination's clock when that keeps one, the offset JS Express's own feed always gives it:
  borrowed from the sorting centre's scans beside it, on Beijing's clock, it came seven hours
  early. J&T Express Germany's German rows in that feed have digits an hour behind UTC, as JS
  Express's own adapter reads them, and show Berlin's clock. ParcelsApp files some JS Express parcels under JS Express and Cainiao,
  with JS Express's rows under Cainiao. Those take a known clock of Cainiao's wording, and are
  otherwise read as JS Express's own, borrowing no neighbour's clock nor routing's: without a
  place, a row is the destination courier's, on its clock, or one of JS Express's own steps, on
  China's, and keeps its wall clock. Borrowed from the airport scan before them, a destination
  courier's scans came an hour late. This is no rule for
  every line on China's clock: Hualei's tenants (Mayi Yinfu) and DHLink date their scans
  abroad on Beijing time.
- Juxi Express relays the scans of the carrier that delivers abroad at the facility's wall
  clock. On Beijing's clock, a British delivery office's rounds came at night, and its copy
  of USPS's departure from a Chicago distribution center came before USPS's own acceptance
  there. Such a scan takes the clock of the town, state or province its place names, or the
  single clock of its country, and keeps its wall clock in a country of several. Juxi's own
  rows, in China or with no place, keep Beijing's.
- SFC files the destination's airport, customs and courier rows at the destination's wall
  clock. Read on Beijing's, a Mexican courier's scans came fourteen hours before that courier's
  own rows of them. `sfcAbroadZone` gives them the destination's one clock, or their wall clock
  in a country of several; SFC's own rows, in China or worded as its legs there, keep Beijing's.
- SXW Express gives the rows it copies from its partner and the carrier delivering abroad at
  their place's wall clock, as its own adapter reads them. On Beijing's clock, the catalog's,
  Royal Mail's acceptance at a mail centre came eight hours early. Such a row takes the clock of
  the town, region or airport its place names, Australia's east coast for Australia Post's
  suburb-and-state rows, or its country's single clock, and keeps its wall clock in a country of
  several. SXW's own rows, in China or with no place, keep Beijing's.
- Joom Logistics relays the scans of the lines, posts and couriers that carry its parcels at
  their place's wall clock, as its own adapter reads them. On Hong Kong's clock, the catalog's,
  a clearance at Liège came seven hours before YunExpress's own row of it. Such a scan, placed
  outside China and Hong Kong, takes its place's clock; Joom's scans in China or with no place
  keep Hong Kong's.
- HuaHan Logistics relays the carrier delivering abroad at each facility's wall clock, as its
  own adapter and 17TRACK's copies read it. A row placed abroad takes its place's clock, or keeps its wall
  clock in a country of several; after the hand-off ("Has been given to local carrier"), a row
  with no place takes the destination's single clock, unless Landmark Global relays the leg. A
  partner's row it relays with no place keeps the partner's clock (CTT Express's notice, Madrid's).
  USPS's rows in its copy of USPS's feed, a row whose wording states the facility's clock, and
  HuaHan's own rows keep Beijing's, its arrival at the destination airport too.
- UBI Smart Parcel relays its partners' scans abroad at their place's wall clock, as its own
  tracker gives them. On Beijing's clock, the catalog's, Australia Post's scans in New South
  Wales came three hours late. Such a row takes the clock of the state an Australian suburb
  names ("EXAMPLE SUBURB, NSW") on a parcel bound there, of the airport, town or region its place
  names, or its country's single clock, and keeps its wall clock in a country of several. UBI's
  rows in China or with no place keep Beijing's.
- Cyprus Post relays a sending post's rows abroad at their place's wall clock, as its own tracker
  gives them, with the country as ISO 3166 writes it ("United States of America (the)"). On
  Nicosia's clock, the catalog's, an office of exchange's rows in Los Angeles came ten hours
  before Cyprus Post's own. Such a row takes its country's single clock, or in a country of
  several the clock of the town its office names, and otherwise keeps its wall clock. Rows in
  Cyprus keep Nicosia's.
- Rincos relays the rows of the forwarder that flies its parcel in Korean time wherever they are, as
  its own adapter reads them: a place in three parts ("CHICAGO, ILLINOIS, US") keeps Seoul's clock,
  the catalog's, and so do its rows in Korea or with no place. The courier's rows after them are at
  their place's wall clock: that of the state or province named by code on a parcel bound there, else
  of the town, or the country's single clock. In a country of several they keep their wall clock.
  Colis Privé's sentences, which name no place, are on Paris's clock.
- Muser's copies of the delivering network's scans in the US follow the wording with the town
  and ZIP Code past a run of spaces, at the town's wall clock. As in Muser's own adapter, the
  town becomes the place, with the state the ZIP Code is in and the ZIP Code, and the scan takes that state's clock:
  on Muser's Chinese clock a delivery round went out thirteen hours before Muser's own row of it.
  Its other rows keep Beijing's.
- Home clocks: some networks are named their own way, and their dates are their own
  instants or labels shown on their home clock wherever the scan was (checked
  2026-10-10). "Italy Post" has Poste Italiane's epoch milliseconds on Rome time. "New
  Zealand Post" has NZ Post's UTC instants on Auckland time, also for the scans it relays
  from abroad ("Hong Kong"). "Singapore Post" has SingPost's "+08:00" digits, also for its
  scans in China, and "SunYou - Sytrack" those of the origin leg of SunYou's feed, on
  "+08:00". "Landmark Global" has its tracking page's US Central clock, also for the
  partner scans it relays. "Intelcom Express" has Intelcom's epoch milliseconds on Montreal's
  clock, four hours before Intelcom's own instants in summer and five in winter, while its rows
  under "Dragonfly Shipping Canada" are those instants, as are Dragonfly's in the Netherlands and Australia, which the
  catalog's home clocks would put one and ten or eleven hours early. Step 1 reads them on that clock.
  "International Bridge" has UTC instants, wherever the scan was: its receipt and departure at a facility came at the minutes
  USPS states for the same scans, so they are read as UTC, not on its Utah clock. Veho's rows are UTC too: one at a
  California facility came at the second of Veho's own instant, so they are not read on New York's clock, the catalog's.
  SupCourier's rows are UTC too: read on New York's clock, they came five hours after WANBExpress's rows of the same scans.
  So are the placed scans of YTO's line to Japan, which came eight hours before 17TRACK's copies when read on China's clock.
  So are Fanzhirun International's: its label came at the instant the delivering network gives it. "Passport Shipping" has
  the digits of Passport's page, which labels every clock UTC: its own steps, and on a parcel whose reply also files
  the partner Passport converts (UniUni, FleetOptics or Parcel Right), all its rows, are UTC instants, as Passport's
  own lookup reads them; read on New York's clock, its copies of Parcel Right's landing in Brisbane and customs
  clearance came five hours after Passport's rows of them. Its other rows take their place's clock, or keep their
  wall clock without one. "ParcelRight" has DAI Post's local clocks under the UTC label: its landing in Brisbane read
  as UTC came ten hours after Passport's row of it, so a scan in a country of one clock takes that clock and the rest
  keep their wall clock, as DAI Post's own lookup reads them. SunYou's feed dates its destination leg,
  from "Arrived At Destination Country Airport" to the delivery, the delivery office's arrival
  and the pickup point's readiness included, on the destination's clock ("+02:00" for Spain,
  where EcoScooting's own instants agree), so those scans take the destination's single clock,
  or in a destination of several the clock of the town they name there, or else only a guess; in
  Russia, Moscow's, as Russian Post's own rows show. "iMile" has the digits of iMile's
  page, which writes every scan on the recipient country's clock, wherever it was: they
  take the clock iMile's own lookup reads them on, the destination's single one or Sydney's
  for Australia, or else keep their wall clock. A Chinese forwarder's copies of them under the same name, the centre in
  brackets before a short step ("【…】received"), are on Beijing's clock: each reads seven
  hours ahead of iMile's own in Italy. Under "4PX Express" the same copies, and 4PX's hand-over
  to iMile, take Beijing's clock too, as 4PX's own feed states them. "FAR" has the digits of FAR International's tracker,
  which states each scan's offset, China's or the last-mile carrier's abroad: its copies
  keep their wall clock, as FAR's own scans without an offset do. So do YITU's, whose tracker
  states offsets that are not always the rows': read on its Beijing clock, YWE's order record it
  relays came eight hours before YWE's own instant of it. "Shouwu Express" has the
  epoch Shouwu stores, in UTC and without a place: Shouwu's own tracker dates its rows in China
  and Hong Kong at the same instants, eight hours after China's clock would. BUFFALO's rows have UTC instants in
  China and South Africa alike: Yanwen's own rows date the hand-over to BUFFALO two minutes before its intake on that
  reading, and on South Africa's clock each came two hours early. DTDC's rows are UTC instants too: its own
  tracker has each of them at the same minute on India's clock. "Turkish Cargo" has UTC instants
  on its feed's rows ("Shipment Accepted. 1 Pieces/…"): Turkish Cargo's own tracker dates a booking at the same
  second on its Istanbul clock, and an acceptance or departure at the same minute on its airport's. Its bookings
  go once a row of the freight's own is there, as Turkish Cargo's own adapter leaves them out. "MailAmericas" customs scans in the destination ("Customs at
  destination. …") are on that country's clock, as MailAmericas's own reply dates them: Argentina's,
  Colombia's or Peru's; Mexico's and Chile's several clocks leave them as they are. "Royal Mail", "Parcelforce" and "Parcelforce Worldwide" have the labels
  of Royal Mail's tracker, on London time at home and beyond Europe: a South African
  office's scans have the instants of the South African post's own clock that way.
  Their European partners' relays are on another clock (below), and so are their rows at
  partners' offices in the United States and Australia, which Royal Mail labels with one offset
  per country ([Royal Mail](../../carriers/royal-mail/README.md)). Read back to the office's
  wall clock, such a row is placed by its USPS facility's state or its town; one that names
  only the country takes the one zone Royal Mail's other rows place there, and otherwise keeps
  that wall clock. Read on London time, a receipt at USPS's service centre in Los Angeles
  came three hours before USPS's own. Correios Brazil's ("Brazil
  Post") have the digits of Correios' own tracker, whose rows name America/Sao_Paulo, and
  17TRACK's -03:00 copies in Brazil agree: they are read on Brasília's clock, which the
  catalog's UTC and Brazil's several zones left out. Its copies of the sending post's scans
  are that post's (below). A scan at a Correios unit (BR, the state's letters, the unit's
  number) is on that clock under any carrier's name: UPU's copies and India Post's have
  Correios' digits. Swiss Post's office of exchange rows in its own words ("Item received at
  OE (OE)") are on Swiss Post's clock when they come under no carrier on a parcel bound for
  Switzerland: Cainiao's rows of the same receipt, stated +01:00, have their digits. "Shopee
  Express Brazil" has Shopee's UTC+8 digits wherever in Brazil the scan was: SPX's own
  tracker dates the same scans, to the second, eight hours earlier. SEKO's rows of an
  OmniParcel GX parcel have the digits of OmniParcel's tracker on its default clock, a fixed
  +10:00, wherever the scan was: read on SEKO's Chicago clock, the catalog's, a parcel's scans
  in Canada came 16 hours after the tracker's UTC instants of them. "CTT Express" has Madrid's
  digits at its offices: its own tracker states the same scans at Madrid's offset, and its
  offices place none, so the catalog's UTC label put them an hour late. Its rows without an
  office have the instants its tracker states. "South Korea Post"
  (Korea Post's page) and "Posten Norge - Norway Post" (Bring's offsets, in Denmark too) were
  checked at home only, so their home clock is a step 3 guess that a location in another
  country rules out. So is "Yanwen Logistics"'s, China's: its shipment information came at
  the minute of Yanwen's own row, stated +08:00. Yanwen files its own rows without a place, so
  one with a place no step locates is its copy of the delivering post's scan, on the
  destination's clock where that keeps one: Poczta Polska's own words at a Polish office had
  the digits of Poland Post's scans, stated +01:00. Yanwen states its destination leg, from the
  arrival at the destination's airport or port to the batch handed to the delivering carrier, at
  the destination's offset, so ParcelsApp's copies of those rows take the destination's clock, or
  keep their wall clock when it keeps several: read on China's, a parcel's arrival and clearance
  in Britain came eight hours before Yanwen's own rows of them. The delivering carrier's rows that Yanwen and WanbExpress
  relay in Yanwen's sentences ("Your shipment has arrived at sorting center") take that clock too: read on
  China's, a French arrival and sort came seven hours before Cainiao's own. So do the short labels of the
  last mile's feed under Yanwen's name ("Inbound", "Out for delivery"), in a destination of several clocks
  on the clock of the state or town they name. Posten Norge's notices are on Norway's when Yanwen's
  copy of them is the only one. So was "Japan Post" (2026-10-11): Japan Post's portal gives local
  times, 10:27 for a delivery in Japan that Cainiao dates 10:27 GMT+9 and Ship24 01:27Z.
  So were "Yodel" and "InPost UK", InPost's UK network, and "Collect+", PayPoint's
  shop network, on London time: InPost's own offsets give the same instants. So was "XZG", a
  Shenzhen line provider that DHLink relays, on China time: XZG's own tracker and DHLink's
  give its digits, and DHLink records its warehouse scans within seconds on its system
  clock, which is China's. DHLink's copies take DHLink's catalog zone, so XZG's scans stay
  one with them whether a reply has them or not, whatever zone routing passes. So was
  "LIB", LiBaoTongXu, a Putian line provider whose US line DHLink carries, on China time:
  its warehouse receipt had the digits of DHLink's own row of it. Its site code there ("PT")
  names no country, so it places no scan; read as Portugal, the receipt came eight hours late. So was
  "SPL", Saudi Post, on Riyadh time: its own tracker dates an origin post's scans and an
  EMS partner's abroad on their own place's clock ([Saudi Post](../../carriers/saudi-post/README.md)),
  so a location in another country, or a copy at the same place (above), dates them
  instead. So was "BRT Bartolini", with or without the identifier type in brackets, on
  Rome time: its dates have the digits of BRT's own page, which writes its depots'
  Italian wall clocks; BRT's catalog zone, UTC, read them two hours late in summer.
  So was "South Africa Post Office", on Johannesburg time: on a parcel from the UK, its
  copy of the departure from the British office of exchange has the digits of Royal
  Mail's own scan, on London time, so a location in another country dates its scans
  instead; read in the catalog zone, that copy came an hour early.
  So was "Emirates Post Group", Emirates Post, on Dubai time: its own tracker gives the same
  scans at the same digits, on Dubai's clock where it names a UAE city, and read on the
  catalog's UTC they came four hours late, after the UPU's copies of them. One that names a
  UAE city is placed there.
  So was "SF-Express", SF Express, on China time: its own tracker states the same scans of a
  parcel within China +08:00, and read on the catalog's UTC, ParcelsApp's copies, which name
  no place, came eight hours late, the newest after the read.
  Royal Mail's relays of its partners' scans abroad are on Central European time in summer
  and on UTC in winter, whatever the country's clock: in summer its receipt and departure at
  France's office of exchange have the digits of La Poste's own scans, and its "Item Received"
  and customs scans in Portugal come an hour after CTT's digits, at the same minute; in winter
  La Poste's, Poste Italiane's and Poczta Polska's own scans come an hour after its digits.
  Step 1 reads a Royal Mail scan located in another European country on that clock, and so one that puts the item
  "in the destination country" on a parcel bound there, with no place or a partner's bare
  facility name, as Royal Mail's own adapter does, and so for Parcelforce's names. A name or relay added here moves its stored scans (see Limitations).
- Pitney Bowes's London clock is only its UK hub's. Its other scans are read as Pitney
  Bowes's own adapter reads them: Interpost's import declaration and clearance, placed by a
  country alone ("Customs Clearance" at "IT"), on that country's clock; the platform's
  unplaced scans at the hub ("In Transit", "Item processed at Interpost", the hand-over) on
  their fixed clocks; and the destination post's scans it relays with no place on the
  destination's single clock, else as wall clocks. Its relays of Poste Italiane's delivery
  have the digits of Poste's own instant on Rome time. "TrackYourParcel" relays the same
  scans at the same digits in its own words, and takes the clock of Pitney Bowes's scans at
  the same minute. Read on London's, they came an hour or two off Pitney Bowes's own rows.
- China Post's dates are its scans' wall clocks under a UTC label. A scan whose place is
  written in Chinese, ends with a mainland province ("Example City, Guangdong") or is only
  the city of one of its processing centres ("Shenzhen") is read on China time, as
  17TRACK's "+08:00" copies of the same scans are. Its other scans go through the steps
  like any, and one that no step places, with no place or one they cannot tell ("Example
  Town ENG GB AB1"), is read on China time too: 17TRACK's "+08:00" copies of its airline
  handovers and of its scans at such places have the same digits. Its copies of the
  destination post's scans, placed by the start of the destination's Chinese name ("哥伦"
  for Colombia) or sent from its office abroad ("境外经转局"), have that post's digits, as
  UPU's copies at the destination's office of exchange show: they are read on the
  destination's single clock, else kept as wall clocks. So are its English copies whose
  place is in the destination, by the country's name or, on an item to the US or Canada, a
  state or province. A row the destination post placed by its office in that post's own
  script, such as Russian Post's "Москва 44", is read on that town's clock, as 17TRACK's and
  Track123's copies are: on China's, a day's scan at midnight came hours before 17TRACK's copy
  and both showed. Its own lines for those scans, a processing centre in brackets
  ("邮件到达处理中心【…】"), its trunk transit ("干线中转") or a clearance named by the country's
  code, keep China's clock: China Post's tracker gives them "+08:00". Its labels in Chinese show in English where China
  Post's map knows them, staged as the Chinese was, with their place left to the location,
  as 17TRACK's copies of them are. A copy at a place of China Post's own ("Final delivery" at a code)
  takes the zone of another network's scan at the same minute in the destination, the
  post's own or UPU's: on an item to New Zealand, its delivery had the minute of New Zealand
  Post's, and read on China's clock came five hours later. Its UPU and EMS scans come under
  those names, their place a code or a postcode ("GZSGJHHJ", Guangzhou's office of
  exchange). Theirs from posting to
  departure from the office of exchange are read on the origin's clock, the reply's
  `originCode` or the country of an S10 number: they share their digits with China Post's
  scans in China, and read as UTC export customs came after the release. UPU's scans placed
  only by the code of an office in the destination keep their wall clock for the places step
  to date: they have the destination post's digits, and a town's name ("MADRID") is read
  first. On an item to the US, one placed by a ZIP Code alone is on that state's clock. Australia has several clocks, so an Australian origin's scans take the state or
  state capital their place names, as Australia Post's own offsets do; one naming neither
  stays a guess. Australia Post's own scans there take the state or capital their place names
  too, a state ParcelsApp writes in title case ("Example Town, Qld") among them, and its "WA" or "NT" is no North American code. A posting names its office, which can be in another state than the scan:
  UPU's "BRISBANE" posting of an item Australia Post received in New South Wales has the
  digits of Australia Post's "+11:00", as does EMS's copy under the office's code. A posting that only its
  office's capital places therefore borrows the clock of its feed's other scans, as a wall
  clock does (step 3 of Wall clocks), and takes the capital's only when there is none.
  A UPU or EMS scan whose place puts it only in another country of several clocks
  ("CURITIBA, Brazil") is read on the clock most of that country's people live on: Correos
  Chile dates a posting UPU names in Santiago, and Correios Brazil an arrival in Curitiba,
  at the same digits on their own clocks. The US, Canada and Australia are left to their
  states, and a state's code ("EXAMPLE CITY, MN") names no country. A scan of that leg that
  nothing else places takes the clock of a copy of it in the same words at its minute, else
  of the scans at its minute in the origin country when they share one: UPU's posting of an
  item posted in Russia, at a postcode, had the minute of Russian Post's acceptance on
  Moscow's clock, and read as UTC came three hours late. The destination post's copy at that
  minute is on its own clock and is not counted.
- CTT's copies ("Portugal Post - Portugal CTT") have the digits of CTT's own tracker, the
  clock where each scan happened, under a UTC label. An office of exchange or a CTT site
  names its own clock ("GBLALA - …" London's, "PTLISE - …" Lisbon's). ParcelsApp drops
  CTT's event codes, so the Portuguese offices of exchange tell the side of the border: on
  mail from abroad, a scan before the first of them is on the origin's clock; bound
  abroad, one after the last is on the destination's; any other is on Portugal's. Read as
  UTC, a UK parcel's scans came an hour late in summer. A parcel under a number that is no
  postal item's is a private line's, handed to CTT with no post's scans: CTT's notices on it
  are on Portugal's clock, or Madrid's for one placed there.
- bpost's copies ("Bpost Belgium") of an office of exchange abroad, which name the office
  and its country, are on that office's clock, and step 2 reads them so: Landmark's page
  relays a London office's departure at that instant, and bpost's unplaced "Item has passed
  a checkpoint" falls at the same instant on Brussels time, as bpost's copies with no place
  do (step 3).
- Correos's copies ("Spain Post") of an origin post's scans on an item from abroad, "En
  oficina de cambio", "En aduana de origen" and the release from that customs, are at that
  post's clock, as on Correos's
  own tracker ([Correos](../../carriers/correos-spain/README.md)). They are read on the
  clock of the country an S10 number ends with, or stay wall times when it has several.
- Correo Uruguayo's and Slovak Post's copies of a sending post's scans name that post's
  country ("CHINA", "TAIWAN") and are on its clock, as on their own trackers
  ([Correo Uruguayo](../../carriers/correo-uruguayo/README.md)), or stay wall times when it
  has several. Read on Montevideo's clock, China Post's posting came eleven hours after China
  Post's own row of it; read on Bratislava's, Chunghwa Post's came seven hours after Slovak
  Post's own row, which states +08:00. Azerbaijan Post names the country before the office
  ("LATVIA: LVRIXA") as it names a town at home: read on Baku's clock, its copies of Latvian
  Post's scans came two hours before Latvian Post's own. ParcelsApp turns
  La Poste's instants into the wall clock of the country they name ("China", "Reunion"), so the
  digits go back to the instant first. In Réunion and La Poste's other departments that is the
  scan's. Abroad, La Poste shows the partner post's wall clock as if it were UTC on a tracked
  letter (the L series) and Paris time on a Colissimo parcel (the C series)
  ([its clocks](../../carriers/la-poste/clock.ts)): that wall clock is read in the country's zone.
  Taken as the partner's own digits, a letter's deposit in China came seven hours after China
  Post's. Correos de México too shows the wall clock of 4-72's scans in Colombia read as UTC, on
  Mexico City's clock ([its clocks](../../carriers/correos-de-mexico/clock.ts)): read as given, they came
  six hours before UPU's copies of them, which carry 4-72's digits. So it does for USPS's scans
  at an office of exchange, which stay wall times.
  Correios Brazil names it after "Country, ", in Portuguese: read on Brasília's clock, China Post's posting
  came eleven hours after China Post's own row of it. There a name a Brazilian town shares ("FRANCA") is the country. Albania Post's relays under the foreign post's country ("Finland") keep their wall clock, as
  its own tracker leaves them: they run hours ahead of the foreign post's own scans.
  DHL Paket names the country of its arrival abroad ("Portugal") on that country's wall
  clock, as DHL's own tracker shows it ([DHL](../../carriers/dhl/README.md)): read on
  Berlin's clock, it came an hour before the delivering partner's own scan of it. Its record of
  the recipient's order for the delivery names the address's country but stays on Berlin's clock.
  HayPost (Armenia Post) names an office abroad by its postcode and IPS's name of its country
  ("Russian Federation"): read on Yerevan's clock, its copy of Russian Post's acceptance came an
  hour before Russian Post's own row of it. Such a copy from a country of several clocks takes
  the zone of the origin post's scans at its minute, when the origin keeps that zone. Its
  despatch from the sending post's data ("Send item abroad (EDI-received)") is on Yerevan's clock,
  as HayPost's own tracker dates it ([HayPost](../../carriers/haypost/README.md)).
  Tusass (Greenland Post) names the country of a post abroad ("Poland") at that post's exchange
  office: read on Nuuk's clock, its copies of Poczta Polska's scans came three hours after Poczta
  Polska's own rows of them. MaltaPost names a sending post's office by its name and its country's
  code ("EXAMPLE OFFICE (GB)"): read on Malta's clock, its copy of the export came an hour before
  MaltaPost's own row of it ([MaltaPost](../../carriers/maltapost/README.md)).
- Russian Post's copies of a sending post's scans abroad, placed by a country of one clock alone
  ("Netherlands"), take that country's clock: read on Moscow's, an acceptance at a Dutch post
  office came two hours before PostNL's own receipt. Its rows at an exchange office abroad,
  named by country and UPU office code ("Netherlands NLHAGA (NLHAGA)"), are instants under the
  UTC label, the minutes Russian Post's own feed states with the Dutch offset.
- Russian Post's own scans have Moscow time's digits wherever they were, but the US post's copies
  that ParcelsApp files under Russian Post, the country after USPS's words ("Acceptance, RUSSIAN
  FEDERATION"), have the scanning office's. Those at a town in Moscow's or Kaliningrad's zone take
  its clock. The others take that of a scan in Russia at their minute, else keep their wall clock:
  the gazetteer gives a Russian town the zone of the nearest zone city, which puts Kazan on
  Ulyanovsk's clock. Russian Post's export
  ("International processing: Transferred to carrier") at a whole minute beside its own row, which
  Moscow's clock puts at that minute read as UTC, is its copy on UTC's wall clock
  ([Russian Post](../../carriers/russian-post/README.md)) and is read as UTC. Without such a row it
  is the export's own, on Moscow's clock: read as UTC, it came three hours after Russian Post's
  "Released from Russia".
- Nova Post's dates are the instants [its own feed](../../carriers/nova-poshta/README.md) states,
  for scans in Ukraine and abroad alike.
- Speedaf's dates are its sites' wall clocks under a UTC label. Its own feed dates the
  scans up to the departing flight ("Cargo flight departured") on China time and the rest
  on the destination's, and Cainiao's copies of the same scans agree once read that way.
  Scans whose digits come after the flight's take the destination's single clock, or
  else go through the steps; the others, and all of them before the flight, are read on
  China time. Cainiao's copies in a reply with that flight are read the same way, not on
  Cainiao's known clocks: its "Arrived at linehaul office" has the digits of Speedaf's
  "Cargo flight arrived" in the destination.
- TNT's international scans (9-digit numbers) skip these steps. tnt.com gives them
  offsets, and ParcelsApp's `date` is already their UTC instant.
- So do scans named "Asendia United States" or "Asendia USA", wherever they happened.
  Their dates are the UTC instants of Asendia's A1 feed, and Swiss Post's own scans of
  the same item agree (the Asendia USA references in
  [numbers.json](../../carriers/asendia/numbers.json)). USPS's scans in that feed, known by
  their wording or their facility, are its wall clocks labelled UTC
  ([Asendia](../../carriers/asendia/README.md)): they are read on the clock of the state
  they name, or stay wall times. The same A1 scans filed under
  another name are not UTC: an eBay shipment's, under "EasyShip", carry local clocks
  (Ship24's instants and Swiss Post's own scan agree once they are read that way), so
  they go through the steps like any other scan, US ones included (below). Those that
  name only the country borrow the clock of one of theirs that a state places, else stay
  as labeled, hours early.
- ePost Global's feed comes under "EasyShip" too, or under ePost Global's own name, known by its
  label ("Shipment in Transit to the ePost Global Processing Center") or its handover ("In
  transit to … tracking #:"). Both names are read the same way. Its rows
  take the clocks of [ePost Global's own tracker](../../carriers/epost-global/README.md): a
  processing center's scan its state's, its own place-less rows their wall clock, and GLS
  Europe's rows after the handover to GLS Berlin's, even at GLS's gateway in the United States,
  which the routing zone put nine hours late. USPS's scans in the United States are on Central
  time, and other partners' rows keep their wall clock. Its
  record of the shipper's data ("Data Received") and its label are on the shipper's clock, that
  of the ZIP code the record names ("60600,60600"): GlobalPost's own label at the shipper's town
  comes about an hour before the record on that town's clock in every zone, and the processing
  center's clock put a parcel's from the East an hour late. The rows do not show that ZIP code, so
  they lend its clock to no other row; with none, or one of a state of several clocks that no
  town settles, they keep their wall clock.
- GLS's rows at its gateway abroad ("US ORD gateway") are on GLS's clock under any name
  (`glsGatewayZone`). ParcelsApp files GLS's rows on a [GlobalPost](../../carriers/globalpost/README.md)
  parcel under GlobalPost's name: those that name another country are on their depot's clock, not
  on GlobalPost's, New York's, which put an arrival at Utrecht six hours late.
- So do Paack's scans. Paack's timeline gives instants, not wall clocks, and ParcelsApp's
  `date` is their UTC instant: Paack's own lookup gives the same instants scan for scan.
  Read on Paack's Paris clock, they came out two hours early in summer.
- So do Vinted Go's scans: Vinted Go's own instants, in the Netherlands and Spain, have
  ParcelsApp's UTC digits to the second.
- So do Austrian Post's scans: its own instants have ParcelsApp's UTC digits to the second.
  EURODIS's copies of the same scans carry the wall clock and go through the steps.
- So do Straightship's scans: its page writes every clock in UTC, and its own rows have
  ParcelsApp's UTC digits to the second. Read on its Vancouver clock, they came out seven
  hours late.
- So do PTT's scans: PTT's own clocks come three hours after ParcelsApp's digits, to the
  minute. Read on Istanbul's clock, each scan showed twice, three hours apart.
- So do JCEX's scans: JCEX's own rows, stated +08:00, have ParcelsApp's UTC digits to the
  second. Read on Beijing's clock, they came eight hours early.
- So do PostNL's scans in Britain. FedEx International Connect lists the same scans two hours
  after ParcelsApp's digits, on Dutch summer time, so those digits are their UTC instants. Read
  on PostNL's Amsterdam clock, they came out two hours early. PostNL's scans in another country
  have that country's wall clock. In a country with several time zones, the city or region
  supplies the zone. A country alone leaves the time local. PostNL's scans in the
  Netherlands or with no place keep Amsterdam's clock, except its customs stamps ("Item is cleared
  by customs"), which PostNL's own feed states in UTC: read on Amsterdam's clock, a clearance came
  an hour before Cainiao's copy of it. They keep their UTC digits under any carrier's name or none:
  a Chinese line relays the pre-declaration to the minute, and read on that line's clock it came
  eight hours before PostNL's own stamp. So are its label's creation and its processing record when they name
  no place, as in PostNL's own feed: read on Amsterdam's clock, a label came an hour before PostNL's own
  record of it. Its acceptance and bagging stamps ("Consignment received at
  the PostNL Acceptance Centre") are UTC too when they keep their seconds, as in PostNL's own feed;
  those dated to the minute are on the local clock. Cainiao copies such a stamp at the same digits
  to the second, so its copy is that instant too: read on Amsterdam's clock, its arrival in the
  transit country came an hour before PostNL's acceptance it repeats.
- A label filed under USPS ("Shipping Label Created", alone, after "USPS Awaiting Item" or
  before a mailer's place, "Shipping Label Created, EXAMPLE CITY, CA 12345") is read as USPS's
  adapter reads it: on its place's clock, unless that clock dates it after the read, or after a
  USPS scan past the label in the same reply, and UTC does not, when it keeps ParcelsApp's UTC
  label. ParcelsApp gives a label it has just picked up its instant: such labels came minutes
  before the read under their UTC label, and hours after it on their place's clock. A label
  printed at a post office keeps that instant in later reads: on Georgia's clock it came three
  hours after USPS took the item. On their place's clock older mailers' labels matched USPS's own row of the label, a
  line's arrival at its facility and the scan that measured the parcel there to the minute; read
  on UTC they came five or six hours before them. A shipping partner's steps ("Arrived Shipping Partner Facility, EXAMPLE CITY, NV
  12345") and USPS's own scans can repeat their place too; USPS's tracker dates them five or
  eight hours after ParcelsApp's digits, on their place's clock, which they keep, or on Eastern
  time for UPS's facility scan of a Ground Saver parcel, as the USPS adapter reads them. Read as an
  instant, a partner's departure came before its arrival at the same facility.
- ParcelsApp gives a USPS scan it has just picked up its instant, and the place's wall clock
  once it reads USPS again: two scans it returned within three hours came hours after the
  read on Georgia's clock. A placed USPS scan dated more than five minutes after the read is
  held back until a read catches up with it, as the USPS adapter holds USPS's planned
  departures.
- North American scans: the dates of UPS, FedEx, UniUni, EasyShip and DHL eCommerce are
  the scan's local clock, as UPS's own instants, FedEx's own page, UniUni's own feed,
  Ship24's offsets and DHL eCommerce's Webtrack, which names each scan's clock, show on US
  scans (UPS's also in Germany, the Netherlands and Spain, DHL eCommerce's in the UK; no
  public Canadian reference was found), and so are those of the wall-clock carriers above.
  Step 2 reads them in the zone of the US state or Canadian province the location names
  ("Riverside, CA, US", "Charlotte, NC", "Linden, NJ 12345", "Scranton PA", "Mississauga,
  ON, CA", 4PX's "EXAMPLE CITY, IN, US 12345", USPS's "EXAMPLE CITY IL DISTRIBUTION
  CENTER", "EXAMPLE CITY LA PROCESSING CENTER" and "ISC EXAMPLE CITY IL (USPS)", the
  facility kinds the USPS adapter reads), the majority zone where there are several
  except in a town of a part with its own clock (Florida's Panhandle keeps Central time, West Texas Mountain time), as
  in the USPS adapter. A state written out counts only after the country ("Example City
  Minnesota, United States of America", as Orange Connex writes SpeedPAK's), since Georgia
  is a country too. A Canadian province written out counts after its town ("Example Town,
  Ontario", as YunExpress's and GOFO's copies of GOFO Canada's scans come), since no country
  shares its name: read as labeled, they came five hours before GOFO Canada's own instants. A code shared with a single-clock country (CO, DE, IL, IN, MT, NL, SK)
  counts, before that country, only for a town of the state or province: UPS writes both
  "Chicago, IL" and "Koeln, DE". Such a town is never read in the country, whatever the
  carrier: "Denver, CO" is not in Colombia. The town lists come from the server's GeoNames
  gazetteer,
  and a name the country also has for more people stays the country's ("Salem, IN").
  [generate-region-towns.mjs](../../scripts/generate-region-towns.mjs) writes them.
  A ZIP code of the state after the code settles it too: USPS's "EXAMPLE TOWN, CA 90001" is
  California's on a parcel leaving the US. Another shared code ("GA" is Gabon) counts only in a reply that is in North America: one
  scan certainly is, or one names a state or province and none names another country or the
  parcel is bound for the US or Canada: GOFO's hub "EXAMPLE, CA", on a parcel from China, has
  the instant GOFO's own tracker gives on California's clock. A code the reply's own origin
  or destination names (its own, or Australia's "WA" and "NT") is that country's unless its
  town, a ZIP code or the country places it, on the origin's side of the reply's first scan
  certainly in North America and on the destination's side of its last: UPS's "Tunis, TN" on
  a parcel bound for Tunisia keeps Tunis's clock, and "EXAMPLE TOWN WA 6000" on one bound for
  Australia Perth's. A country of several clocks leaves such a scan its wall clock. A copy of such a scan from another carrier, at the same minute with the same wording
  (Cainiao relaying UniUni, YunExpress relaying GOFO), takes the same zone. YunExpress also
  relays a partner's scan in its own words with no place, at the partner's digits to the
  second: GOFO's "In Transit to Next Facility" came as its "In Transit", five hours early as
  labeled. Such a row takes the clock of the other networks' scans at that second when they
  share one, as does one placed only in a country of several clocks (its copy of GOFO's label
  in the "United States of America"); a second of :00 places nothing, since minute-only clocks
  share it. Its scans at a place in a US state or a Canadian province are on that place's
  clock: USPS's facility on its copies of USPS's scans ("EXAMPLE CITY TX DISTRIBUTION CENTER"),
  six hours early as labeled, and a town, its state and the country's code with spaces alone
  ("EXAMPLE CITY TEXAS US") on its own. Its scans with no place at the airport the flight
  lands at there (the arrival, the import clearance, the cargo terminal's collection and the
  hand-over to the last-mile carrier) take the clock of its clearance placed at a town, when
  its placed clearance rows share one, as its own adapter dates them on that airport's. In a
  destination of several clocks outside North America, YunExpress writes a town, its state
  and the country's code with spaces alone ("EXAMPLE TOWN STATE AU"), on the town's clock,
  and gives its other scans there the same digits: its copy of Australia Post's receipt, at
  the country alone, had Australia Post's own. Its scans at the country alone, and those
  with no place after its first scan in the destination, take the zone its scans there
  share. Its scans with no place on China's leg, up to the flight out, are on China's clock
  when its nearest scan with a place, the older one first, is in China, and on Hong Kong's when
  it is there, as in YunExpress's adapter: as labeled, its flight out left eight hours late.
  When no scan of that leg has a place, they take the clock of the reply's origin in China or
  Hong Kong. That
  clock beats a guess, routing's too: on iMile's Dubai clock, for a parcel filed under iMile that
  iMile delivers in Germany, its export clearance came four hours after its own row of it. Other carriers keep their readings: OnTrac's dates are UTC. A scan of these carriers that its location
  places only in the US or Canada
  ("US 12345", "United States") borrows like a wall-clock scan (step 3 above), from a scan
  of its network that a place gives a zone: FedEx's "Shipment information sent to FedEx"
  under the shipper's ZIP code took the zone of the pickup's state, as FedEx's own page
  dates it. Their other scans that nothing places, and those with nothing to borrow, still
  stay as labeled, except a UPS or FedEx scan with no location or placed only in the US or
  Canada. Their own trackers date those at the same digits on a local clock: "Shipper
  created a label" and "Order Created" (at "US" alone in ParcelsApp's copy) not always on
  the pickup's, UPS's customs scan at the clearing agency on the destination's. So such a
  scan is a wall time, left out and counted like an undated
  state, unless routing's zone dates it. UniUni's "UNI DATA CENTER" scans have the UTC
  instants of UniUni's own feed and keep their label. Adding a carrier, a town or a
  province moves stored scans (see Limitations).
- TIPSA's `date` has the digits of TIPSA's own shipment page, which keeps Madrid time for
  every agency ([TIPSA](../../carriers/tipsa/README.md)), so step 1 reads its Portuguese
  scans on Madrid time too.
- CTTYEX's tracker prints every row on Beijing time, the rows abroad too
  ([CTTYEX](../../carriers/cttyex/README.md)), so step 1 reads every CTTYEX scan on that
  catalog zone, an arrival at the destination airport as much as its steps in China.
- Brand zones: a bare brand does not say which network scanned. The GLS and Hermes
  carriers in the catalog all keep Central European time, which step 4 checks for each
  scan, DST changes included. DPD's do not (DPD UK's, Ireland's, Portugal's and South
  Africa's). A "DPD Group" scan takes the zone of the DPD network whose depot range the
  number asked, or a number ParcelsApp names next for the parcel (`next_tracking_ids`),
  falls in, when the destination and, if DPD has a network there, the origin keep the
  same clock. A line carrier's parcel from China that DPD Switzerland delivers names DPD
  Switzerland's number next, and its "DPD Group" scan has the digits DPD Switzerland's
  own tracker dates "+02:00". Otherwise, unless routing passes a zone, it keeps its wall
  clock: DPD Germany's own tracker dates a "DPD Group" handover two hours before the
  label. A brand with a UTC carrier (DHL, through DHL eCommerce) gets no zone and keeps
  its label. A location that names no single-clock country ("Toronto, ON", "Chicago, US")
  can be one of the brand's networks outside the catalog, so step 4 skips any scan with a
  location, which keeps its wall clock too. A location-less GLS or Hermes scan from such a
  network would still be read as Central European time.
- DPD Germany's page writes every scan on Berlin time, a Portuguese depot's too, and
  ParcelsApp copies it under the bare name "DPD". On a number of DPD Germany's depots, step 1
  reads those scans on Berlin time.
- Brand zones follow the catalog. A new GLS or Hermes carrier, or a changed `timezone`, on
  another clock turns step 4's shared zone off for that brand, and a new DPD network or
  depot range changes which parcels it dates. Either moves stored scans, and so their
  event ids (see Limitations).
  `hints.test.ts` pins the current zone sets so the change cannot pass unnoticed.
- The rendered page prints the same UTC digits (`dd LLL yyyy HH:mm`) and names each
  scan's carrier under its wording (`.event-content .carrier`), so it goes through the
  same steps and gives the same instants, and event ids, as the JSON reply. It shows no
  scan location, so step 2 never applies there and nothing rules out steps 3 and 5. A
  wall-clock carrier's scan there has no place to be read in and no placed scan to copy or
  borrow from, so routing's zone, a guess, dates it, else its known clock, else its label,
  and its UTC digits carry no offset for GOFO France's copies to take. Nor can it tell
  which UPS or FedEx scans have no location, so routing's zone dates all of theirs, else
  their label. The page names no destination, so only an EcoScooting reference gives one there, and a
  "DPD Group" scan takes no clock from DPD's networks (step 4). The server's timezone is
  never used. It prints a state with no date as `aN Inv NaN` at `aN:aN`, which
  is counted the same way, as is a placeholder date.
- An acceptance by one carrier after another already moved the parcel (in transit or in
  customs) reads as in transit: DPD's "Parcel handed" when it takes a cleared parcel from
  the line carrier is a hand-over, not a new start. An acceptance on a wall clock that
  would sort above another carrier's dated move is one too, though within a day it may
  come first, so it never sets the stage back over that move.
- A delivery, or a bare "Delivered", is left out when a scan of the reply moves the parcel on (accepted,
  in transit, in customs, out for delivery or a failed attempt) more than a day later.
  ParcelsApp words a leg's end so: a first carrier's on the day it hands the parcel to the
  next, and MailAmericas' "Delivered by Airline" before the destination's customs. The day
  covers the hours a reply's networks' clocks can stand apart.
- Russian Post's summary of a delivery ("Вручено 22 октября") names no carrier and comes on the
  delivery office's wall clock, while Russian Post's own scans have Moscow time's digits. A
  summary in the delivered stage whole hours, from one to twelve, from a dated delivery
  repeats it and is left out; read as UTC it put the delivery hours late.
- MailAmericas' hand-overs in the destination country read as in transit in English and
  in Spanish ("Entregado por Aerolínea", "Entregado a Distribuidor"); only its finished
  process is the delivery.
- ZTO International's lines on a consolidated parcel to Hong Kong come in ParcelsApp's English
  for its tracker's Chinese, words the shared rules leave open. Each takes the stage of the
  step its tracker files the line under, and keeps ParcelsApp's
  words: "Pre-order notification" (预报下单) is the order, "Your package has been received"
  (您的包裹已入库) and "The package has been shipped" (包裹已出库) the warehouse taking the parcel in
  and sending it out, and "Self-pickup shelf" (自提上架), two hours after the round, the parcel
  waiting at a pickup point.
- Cross-border replies stay uncertain: scans can be filed under the wrong operator (an
  India-to-France parcel listed La Poste scans under India Post).
- Notices are skipped, not events: `require_fields` rows, postcode, sign-in and
  destination-country prompts, and rows rendered with a date but no time.
- Some carriers' labels arrive written twice (TIPSA's `ENTREGADOENTREGADO`), or followed
  by themselves in brackets, in the same capitals or not (`飞机进港(飞机进港)`). Such a label
  is read once, its first copy, in the JSON reply and on the rendered page; any other label
  is kept as sent.
- Chronopost's notice to the recipient arrives with its message type and medium appended
  ("… Type du message : …"). It is read as the notice alone, as Chronopost's own tracker
  lists it; the shared event builder does this for every provider.
- Chronopost's scan at a partner's depot abroad ("… - PT (depot 0001)") has the depot's
  wall clock, as in Chronopost's own answer, so the depot's country dates it rather than
  Paris. The pickup point's name and address or the scan's comment, which ParcelsApp
  appends to the place, are left out, and the French wordings take their stage from
  Chronopost's map.
- `carriers` and `services[].name` become `reported_carriers`. They include carriers
  ParcelsApp asked without an answer, so `discovered_carrier` comes from the one name
  they list, or else from the carrier every scan names (`states[].carrier`), when that
  name maps to a catalog carrier. A bare brand ("DPD Group") maps only when the number
  leaves one of its catalog networks (a DPD depot range picks DPD Switzerland or
  France); routing then confirms it with that carrier's adapter. The rendered page's
  per-scan carrier names give the same hints. The carrier and service ParcelsApp names
  "url", its link to another tracker, are left out. When every scan names one catalog
  carrier and the name the list gives has no scan, the scanned carrier is the hint: a
  list naming DHL Express beside Yanwen, whose scans they all were, would otherwise give
  DHL Express for ten digits whose DHL check digit holds by chance. The listed carrier
  stays when the number's rules claim it at high confidence, when both share a brand, or
  when the scanned carrier follows parcels under a partner's number, as Cainiao does. A
  customs agent's scans alone name the agent even so: CACESA clears parcels under the
  Ecoscooting number they carry, days before Ecoscooting scans them.
- A number ParcelsApp names next for the parcel (`next_tracking_ids`, "Next tracking
  numbers" on its page) becomes `delivery_tracking_number`, with its carrier as
  `delivery_carrier`, when the carrier of the newest scan is a catalog carrier whose own
  rule claims it, a bare brand resolved by that number: a line's parcel that DPD Poland
  carries on names DPD Poland's waybill next. The tracker then asks that carrier's own
  adapter, which keeps the parcel's last leg direct when no tracker serves the line. A
  number of a carrier with no later scan, such as an earlier leg's, or two such numbers,
  name no partner. When every scan is that partner's and the asked number's own rules do
  not point to it, as with Hermes's rows under its own number for a forwarder's reference,
  the scans name no `discovered_carrier`: the partner would not know the asked number.
- The destination country the reply names (`destinationCode`, else a `destination` that
  is a country name) becomes `destination_country`, which routing uses to propose the
  destination's post for a postal number. A country only read off a reference ("CNPRT")
  dates scans but is not reported. Sender and estimate fields are not kept, and neither
  are ParcelsApp's `Estimated delivery` rows, a forecast dated ahead of the read. Nor is
  GEODIS Poland's "Transferred Data" under "Pekaes": its tracker's summary before the first
  scan, which ParcelsApp dates ten minutes after each of its reads.

## Limitations

- A change that moves a scan's instant gives it a new event id. No identity policy can
  relabel it: ParcelsApp's dates are UTC and carry no code. The app leaves out a scan moved
  by whole quarter hours, up to 14 hours, with the same wording, as a copy of its stored
  row, so nothing is stored or announced twice. That row keeps its old instant until a
  re-key, and a scan moved any other way gets a row of its own. A scan that loses its
  instant, now kept as a wall clock, leaves its stored row as it was.
- Postcode unlock is unverified. For an invalid postcode, SEUR and bpost repeat
  `require_fields` instead of returning an explicit error, both in the real form and via
  HTTP. Verifying the unlock needs a known valid number and postcode pair.
- Rate limit. ParcelsApp blocked an address after about 145 lookups in 40 minutes, three
  or four a minute, most of them for numbers it had not cached. From then on it answered
  every lookup from that address with an instant bare `{"error":"NO_DATA"}` and HTTP 200,
  for any number, on the website too, for more than four hours. Another network got
  answers, and so did the production server, at a few lookups an hour. Another address
  was blocked the same way after about 45 requests in 10 minutes.
- Test with the adapter, not curl: curl's `User-Agent` names no browser and curl sends no
  client hints or fetch metadata, so ParcelsApp refuses it.
- Email, phone, house-number, sign-in and country-selector forms are not supported.

## Rejected approaches

- Plain GET of the tracking page: returns the application shell only.
- The API-key client (`locky42/parcels-app-provider`): needs a provisioned key.
- Browser-only lookups (as in `thefuga/parcelsapp-crawler`): slower, and unnecessary.
- Retrying an empty answer in the caller's country through the website's country selector
  (`extra[manualCountry]`; the top-level `country` alone selects nothing): it recovered no
  history in a host's lookups, and spent a request each time.

## Testing

`npm run test:carriers:live -- providers/parcelsapp` with
`PARCELSAPP_LIVE_NUMBER` set, and optionally `PARCELSAPP_LIVE_POSTCODE`,
`PARCELSAPP_LIVE_EXPECTED_STATES` and `PARCELSAPP_LIVE_EXPECTED_EVENTS`. Keep live
values out of the repository. Unit tests use synthetic
[fixtures](fixtures/README.md) and never contact ParcelsApp.
