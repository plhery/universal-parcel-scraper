# USPS

United States Postal Service tracking from the server-rendered tracking page, loaded in a
browser because Akamai blocks plain HTTP. Also covers incoming international mail that keeps
its original S10 number when USPS delivers it.

## How it works

The adapter accepts 20- or 22-digit labels, checksum-valid 26-digit IMpb identifiers,
and checksum-valid UPU S10 numbers with any country suffix. Scanned IMpb barcodes
may include a five- or nine-digit routing ZIP after `420`; the adapter strips only
a uniquely valid routing prefix before querying and checking response identity, and
reports the package identifier as `canonical_tracking_number` so a consumer can keep
the number without the recipient's ZIP code. When both readings of a 34-digit barcode
pass the check digit, the one whose Mailer ID fits its channel is kept; when both or
neither fit, the barcode is rejected.
[Publication 199](https://postalpro.usps.com/pub199) defines that structure and
the PIC checksum and its channel identifiers: `92` to `94`, plus retail `95` and the
legacy `91` on 22-digit PICs.
A 22-digit PIC selects USPS when its check digit passes and its Mailer ID fits the
channel: nine digits starting with 9 for `92` and the legacy `91`, six digits
starting with 0 to 8 for `93`. A 26-digit PIC on channel `92` selects USPS by the
same test; one on `93` stays a suggestion. Austrian Post and Estafeta also issue 22-digit
numbers, but none known starts with a USPS channel. DHL eCommerce tracks the `9261`
and `9361` families as well, so those stay suggestions; a 26-digit `9261` barcode, or a `92419` one with a 5 behind
its Mailer ID, also suggests UPS, whose Mail Innovations service prints both. Those barcodes, and the two families behind a routing
code, are those carriers' more often than not, so none puts USPS first. A routing barcode selects USPS
when its PIC would, except around a 22-digit PIC when a ZIP+4 add-on starting with 92 to 94 could also
open a 26-digit one. Other matching IMpb rules prioritize USPS as a candidate. None of them
establish shipment existence.
Twenty digits with no other structure are suggested too, as USPS prints some domestic labels
that way, but the browser phase of recognition asks USPS about them only for a lookup from the
United States: elsewhere such numbers are other carriers' SSCC labels and national numbers.
Opt-in browser recognition reuses the lookup
and requires dated activity. Anything else is rejected before a request. With neither browser it
fails at once with `ChallengeError('USPS challenged direct tracking; configure
FLARESOLVERR_URL for browser fallback')`.

1. `browser`, with `USPS_BROWSER_WS_ENDPOINT`: a private Google Chrome that has a window, on a
   residential connection, loads the tracking page. USPS's verification accepts that browser
   and leaves headless Chrome, Chromium and the browser service's Firefox on a blank wrapper,
   from a residential address as from a server's. A new context's first navigation gets the
   wrapper, whose script earns the session; the page is asked again two seconds later and loads
   tracking. The accepted session's USPS cookies are kept in memory and given to the next
   lookup's context, which then loads tracking at once: about five seconds for a new session,
   under two after it. A kept session that gets the wrapper or the outage page is forgotten.
   Pictures, fonts and video are not loaded, a third of the page's bytes; Akamai's own requests
   are. The endpoint is a [private browser worker](../royal-mail/README.md) started with
   `ROYAL_MAIL_BROWSER_HEADED=1`. With a browser service too, this step has twenty seconds, and
   a wrapper, an outage redirect, an unavailable worker or that time running out hands the
   lookup to `trawl`. USPS also turns new sessions away on every address for hours at a time,
   this browser's included, which then spends about fifteen seconds on the wrapper; in some
   spells it refuses one read in three. Once two lookups within fifteen minutes end on it,
   lookups read through `trawl` first and through this browser only when `trawl` fails or is
   paused, so the wait goes only where it can still help. That order stays until this browser
   loads a page `trawl` failed to: no lookup then waits only to learn whether USPS still refuses
   it. In such a spell `trawl` fails nearly every lookup and this browser loads few of them, so it
   rests for fifteen minutes, in which it reads one lookup `trawl` failed every five minutes at
   most, and the others end with `trawl`'s failure within seconds. A wrapper within fifteen
   minutes of the rest's end starts one twice as long, up to an hour. A redirected lookup is read
   again through `trawl` first, which nearly always loads it within three seconds.
   When USPS lets none of the browser service's sessions through, for days at a time, `trawl`
   answers that it has no session ready and reads nothing, while this browser's refusals pass
   within minutes; a resting browser then reads one of those lookups a minute. A host that keeps
   adapters' holds keeps the rest across restarts, and the order for a day.
2. `trawl`: the browser service loads
   `https://tools.usps.com/tracking/…`, runs the interstitial check, and
   waits for the visible tracking number before the rendered DOM is parsed. The verification
   page can finish loading before it reloads into tracking, so network idleness alone is
   insufficient. There is no tracking XHR to capture: the page carries its data
   as HTML.

The verification wrapper can stay blank when its tracking request redirects to
USPS's service outage page. The service captures that exact redirect. USPS sends the first
read of every browser session there and lets only some sessions through, so the service
prepares sessions in the background and reads USPS only through ones it has let through
([TRAWL's README](../../trawl/README.md)). A lookup that finds none ready reads nothing and ends
as indeterminate. A redirect concerns one
read, but redirects come in runs that do not follow how often we read: a read straight
after one redirect usually loads, one after two about half the time, and after three in a
row the next read is redirected more often than not, whether it comes seconds or minutes
later. So a lookup reads up to three times while it is redirected, and once three reads in
a row through one browser service are redirected, its reads pause for five minutes. The
pause spares reads rather than waiting a spell out: twenty minutes on, the next read fares
about as it does five minutes on. A lookup during the pause reads nothing and ends as the
adapter's own pacing, `rate_limited` with `self_paced` and the wait, so a consumer can
hold its checks until the pause ends rather than count a failure of USPS. The first read after the pause
pauses them again if it is redirected; a page that loads ends the run, and reads go on at
the consumer's own rate. A lookup whose every read is redirected ends as temporary
unavailability. An unresolved verification page remains a challenge; a complete matching
history takes precedence over an earlier outage reply.

USPS turns some server addresses away for hours while others load. With
`USPS_DATACENTER_PROXY_URL` or `USPS_FALLBACK_PROXY_URL` set to an HTTP(S) proxy, other lookups read
through a proxy while the service's own reads are paused: the datacenter one first, and the fallback
one, such as a residential connection, once the datacenter one rests too. Besides three redirects in a
row, the service answering that it holds no session USPS let through on its own address pauses
them for five minutes, and that lookup is read again at once through a proxy, then through the
fallback one if the datacenter one has no session either. A lookup that ends there fails as
`transport` with the reason `no_session_ready` and the service's HTTP reply as its cause, since the
service could not help and USPS announced no maintenance. The browser service carries the whole
context through the proxy, in sessions it prepares there, and never falls back to its own address.
Outside a pause only a redirected lookup reads through a proxy. A refusal of the service's address
leaves the proxies' sessions loading tracking; USPS's own outage sends all of them to its outage page.
USPS sends single sessions there rather than every read, so a lookup redirected on the service's own
address or through the datacenter proxy is read again through the datacenter proxy, which loads the
next read after a redirect three times in four, and on the own address only while the datacenter
proxy is paused. It is never read again through the fallback proxy. A datacenter address gets
isolated redirects among loaded pages as the service's own does, so the datacenter proxy pauses for
five minutes only after three in a row. The fallback proxy rests until the own route's pause ends once
USPS sends one of its reads to the outage page or the service has no session there. The service keeps
one session through each proxy, two through one that reads lookups often, and prepares the next within
a minute once USPS turns one away, so the datacenter proxy with none ready rests for a minute. With no proxy left, lookups end as `self_paced`,
with the wait until the first route can read again.
Each read's step record names its route, `default`, `datacenter` or `residential`, without the
proxy's address.

The fallback proxy is paid by the byte and shared with other carriers. A tracking read through a
proxy measures about 2 MB, a redirected one about 0.6 MB, whether or not images, fonts and styles
load, and the service's session trials come on top. So a read through it is charged 4 MB against a
daily share, `USPS_FALLBACK_PROXY_DAILY_BYTES`, 60 MB by default. The share refills continuously,
holds at most a quarter of a day's share and starts with one read. While it is spent, lookups the
datacenter proxy cannot read wait as during a pause.

A host that keeps adapters' holds (`keepAdapterHolds`, see [ARCHITECTURE.md](../../ARCHITECTURE.md))
keeps both pauses across restarts.

USPS sends no rate limit of its own: a lookup that ends as `rate_limited` is the outage pause,
`self_paced`, and sent nothing. Each lookup opens a browser, and checking followed parcels every
ten minutes kept the pause coming back for hours. The catalog asks for a refresh at most every
half hour, and an hour after a failed one, out for delivery included.

Parsing, in order:

- No `.track-bar-container`: `ChallengeError`. A browser can get HTTP 200 containing only a
  JavaScript challenge.
- `#trackingNum` echoes another number: `SchemaError`. The full number, S10 suffix
  included, must match.
- "Tracking Not Available" in `.latest-update-banner-wrapper .banner-header` (unknown or
  expired number): unlocated `unknown`. Only that wrapper counts; `.banner-header` is also
  used by an upsell banner and by the headings of the estimate's tooltips, which are skipped.
- The estimate comes from `.expected_delivery`, whose weekday, date, month and year sit in
  elements of their own ("Wednesday 28 October 2026 by 9:00pm"), and becomes
  `expected_delivery` as a calendar day, or a slot when it gives a window. A newest
  out-for-delivery scan's "Expected Delivery Between 1:15pm and 4:15pm" is a slot on that
  scan's day, unless the banner names another day. A parcel that is delivered, waits to be
  collected or goes back has none. The page
  alternates between "In Transit, Arriving On Time" and, between scans, "In Transit to Next
  Facility", whose banner keeps the day first expected after the other version has moved it:
  that banner's day is not read, and a consumer keeps the day the other version gave.
- History comes from `.tb-step` cards (`.tb-status-detail`, `.tb-date`, `.tb-location`).
  Collapsed cards already hold the full history in the HTML. Undated placeholder steps and
  the "See All Tracking History" control are skipped. Rows of the older
  `.tracking_history_container` table are a fallback.

## Notes

- Detection names USPS for the parcels, EMS, registered, tracked-letter and small-packet
  items it issues: `C`, `E`, `L`, `R` or `U` first, `US` last and a passing check digit.
  First-Class Package International items carry `U` codes such as `UX`. Its tracker
  follows them abroad, and USPS has no HTTP lookup, so recognition could not find it
  for them before a check. `CV` and `CE` codes are left out: Meest's tracker follows
  parcels from the United States under `CV` codes, and a CDEK Forward parcel from the
  United States was given a `CE` code. Other `US` codes stay with the unknown postal
  carrier, which makes USPS a candidate for opt-in browser recognition only. Other
  suffixes reach USPS when callers select it or through the delivery-partner handoff
  route.
- Scan times are facility-local. The state in the location maps to a zone (multi-zone states
  use their majority zone, except in a town of a part with its own clock: Florida's Panhandle
  keeps Central time); a facility without a comma names its state before its kind, as in
  `EXAMPLE CITY NY DISTRIBUTION CENTER`, `EXAMPLE CITY PA PACKAGE SORTING CENTER` or
  `EXAMPLE CITY LA PROCESSING CENTER`. A place
  that gives only a ZIP code is in that ZIP code's state, by its three-digit prefix. With no
  resolvable state the event keeps an offset-free `local_time`, and the page's newest-first
  order is kept rather than re-sorted. USPS writes its international service centre at JFK as
  "JAMAICA" alone; the [place reader](../../places/README.md) puts it in Jamaica, New York,
  unless the parcel goes to Jamaica. A scan abroad names its country, the United Kingdom by
  its official name, and is read on that country's clock. One placed in "CANADA", alone or after
  its office, is on Eastern time wherever Canada Post made it: an acceptance in Alberta or British
  Columbia, customs at Richmond and the dispatch from Vancouver's processing centre come at Canada
  Post's own minutes on that clock. A step USPS dates by its day alone, as it does pre-shipment info, keeps that day as `local_time`.
- UPS dates the one facility scan it sends USPS for a Ground Saver parcel ("Departed Shipping
  Partner Facility") on Eastern time wherever it happens: its own tracker has a parcel's scan
  in Texas an hour, and one in California three hours, before their digits on the town's
  clock. The row names no partner, so the number says that it is UPS: a `1Z`, or the 26 digits
  starting `926129` that UPS prints on parcels it hands to USPS. UPS's Mail Innovations parcels
  have the same 26 digits, but their facility scans are on the place's clock: on Eastern time,
  those in Washington and Utah would stay hidden for hours after they happen, where those in
  Eastern towns show within one. Their history has an "Arrived Shipping Partner Facility",
  which a Ground Saver parcel's never has. Another partner's scans are on their place's clock.
- "In Transit to Next Facility" and "In Transit, Arriving On Time" name no place and are on
  the clock of the facility the item left, whatever scan follows
  ([places](../../places/README.md), `dateLocalClocks`). On an item going west, the next
  facility's clock would date many of them after the page already showed them. A line's copy
  that states the next facility's offset only labels USPS's digits.
- USPS enters some departures at their scheduled time, before they happen. A scan dated more
  than five minutes after the lookup is held back until it is due (`plannedScans`).
- A label row, such as "Shipping Label Created", "Shipping Label Created, USPS Awaiting Item"
  or a merchant's "Merchant Order Receipt Notification", is mostly on the facility's clock:
  DHL eCommerce, 4PX and JS Express date the mailer's own label at its digits on that clock, to the
  minute. One label service, known by its Mailer IDs, writes it at UTC-4 in winter too, whatever
  the facility: Yanwen, JRT and Lingdong date the same labels there. Some mailers write it on
  UTC, so a label row is read on UTC when the facility's zone dates it after the lookup and UTC
  does not. Once both date it in the past, nothing tells them apart and it keeps the facility's
  zone; its row takes over the stored one by its wall clock.
  17TRACK's and Postal Ninja's copies are read the same way.
- A delivery keeps USPS's sentence, which says where the item was left ("Delivered, In/At Mailbox")
  and can name who signed for it (`signed_by`). A delivery back to the sender reads "Returned to the
  sender", with the sentence as its `original_description`.
- Incoming international mail shows "Origin Post is Preparing Shipment", undated, from the
  origin post's electronic notice until USPS scans the item, past the origin post's later
  scans abroad and sometimes after the item arrives. While a scan is dated, the newest
  scan's wording is the status instead.
- While US customs has the item, the current step "Inbound Into Customs" has no date: it is the
  status and no scan. The step that ends it, "Inbound Out of Customs", is dated.
- USPS rewords scans it already shows: an out-for-delivery scan's delivery window changes,
  and the newest place-less step's "In Transit, Arriving On Time" reads "In Transit to Next
  Facility" once a later step comes. The identity policy lets such a scan take over the row
  stored in its earlier wording at its instant and place, a delivery's sentence the row that
  says "Delivered" alone, a place with its ZIP the one without, and a place-less scan the row
  showing its wall clock under another deduced zone. A step reworded and re-zoned between
  two reads matches neither way.
- ePost Global relays USPS's airline acceptance and departure in the event codes' words, at
  the minute USPS shows "Arrived" and "Departed" in the same city. For a parcel ePost Global
  handed over, USPS's scan takes over ePost's row and ePost's copy is left out.
- The reminder to book a redelivery, days after a missed delivery, is a notice: it keeps the
  stage of the scan before it with no source of its own. Where no missed round was listed, as at
  a military post office, the reminder under the page's "Delivery Attempt" heading tells it.
- A scan abroad can name a mail bag beside its city, as "TOKYO INT V BAG 9, JAPAN": the place is the city.
- "Available for Pickup" and a hold at the post office are stage `ready_for_pickup` but result
  status `out_for_delivery`. "Available for Pickup" writes the office's name, address and
  opening hours where other scans write a town: the name and address become the
  `pickup_point`, the scan gets the town, and the hours are not kept. An office with another
  name than its town keeps its street in the scan's place, as nothing parts the two. A delivery
  that says the item was left elsewhere, as in a mailbox, has no `pickup_point`.
  "Arrived at Post Office" is the delivering office's arrival before the delivery round, so it
  stays `in_transit`. So does "Held at Delivery Depot/Delivery Office", a delivery office abroad
  that has the item, minutes or hours before its first round; after a missed round the item waits
  there for its recipient, `ready_for_pickup`.
- A parcel a shipping partner collects and moves reaches USPS with an acceptance scan such as
  "USPS in possession of item". After the partner's transit scans that handoff is
  `in_transit`, as is the parcel's stage; only an acceptance before any transit stays one.
  The partner's own scans are `accepted` for its pickup and `in_transit` for its facilities'
  arrivals and departures, also when USPS adds ", USPS Awaiting Item": that only says USPS has
  not received the item yet, so they are no label, and their clock is the place's, or Eastern
  time for UPS's on a Ground Saver parcel. Below their date these rows name the partner, the result's
  `shipping_partner`.
- A partner bringing a line's parcels from abroad writes its pickup, arrival and departure as
  the line books the parcel, at set intervals, while the parcel is still at its origin; its real
  arrival at the same town's facility follows the flight. Those rows are `registered` pre-advice
  once a later row shows it: the partner arriving at the town again at least 12 hours after its
  departure, or, in a relay's copy, a scan in another country while the rows are in the
  destination. Every adapter's and provider's answer is read so.
- USPS's [list of domestic scan events](https://postalpro.usps.com/mnt/glusterfs/2024-02/PTR%20Event%20Descriptions_Feb_2024.pdf)
  gives each label its status category, which settles the ones whose words mislead: "Picked Up,
  Smart Parcel Locker" is a delivery and "Out for Redelivery" a round, while "Redelivery Scheduled
  for Next Business Day" ends one.
- A return starts with "Return to Sender", "Refused", "Forward Expired" or "Moved, Left no
  Address": the addressee refused the item, or their mail-forwarding order has expired, or they
  moved without one, so USPS cannot forward the item. From that scan the history is the trip
  back (`provider_leg` `return`): that scan, its movements and a missed delivery to the sender are
  the return under way, an `exception`, and the delivery to the sender is `returned`, as "Delivered,
  To Original Sender" is without one of them. The parcel's stage follows the newest scan.
  USPS keeps naming them "Arrived at USPS Facility" and "Redelivery Scheduled for Next Business
  Day", so without this the parcel would read as on its way to the recipient again. The status map declares this (`returnTrip`), so a universal provider's copy
  of a USPS history reads its return the same way.
- There is no direct step: it would only burn the budget on a 403.
- The package path is loaded directly because the legacy query route can return only
  the global header. A recognizable header-only reply, or the tracking page's head
  captured before its body, gets one more browser read within the same budget;
  telemetry retains the first failure. The bot check's blank interstitial, an untitled
  page holding only its script, which the browser can capture before the script reloads
  into the tracking page, gets up to two more: a second read stays on it about as often as
  a first one. A read redirected to the outage page gets up to two more. Other challenges,
  identity errors and rate limits are not repeated. Pasted legacy query links remain
  supported.

## Mobile API leads

The official [USPS Mobile APK](https://play.google.com/store/apps/details?id=com.usps.app)
opens `https://m.usps.com/m/TrackConfirmAction` in a WebView. Its native bridge
handles scanning and saved labels; it does not provide a separate tracking read.
The hosted destination returns a generic 404, which cannot establish parcel absence.

The newer [Informed Delivery APK](https://play.google.com/store/apps/details?id=com.usps.id45833)
contains the `https://apis.usps.com/tracking/v3` API base and native tracking models.
Its account token flow uses authorization codes with PKCE and the `tracking`
scope through `https://keyc.usps.com/realms/USPS-M/protocol/openid-connect/token`.
Obtaining the token requires user sign-in; the APK's client identifier is not an
access token. The tracking API rejects requests without a token with 401, which
does not establish how an authenticated tracking request behaves. This account
flow is not integrated into the adapter. Informed Delivery's household mail,
images and subscriber endpoints are outside this adapter's scope.

The separate [official developer API](https://github.com/USPS/api-examples/blob/main/README.md)
uses `client_credentials` at `https://apis.usps.com/oauth2/v3/token`, with a
registered application's Consumer Key and Consumer Secret and tracking access.
[USPS's access rules](https://www.usps.com/business/api-access.htm) give tracking data
free to a shipper for its own Mailer ID and to a platform a shipper authorizes. Anyone
else, such as a tracker for parcels it did not ship, needs paid access: a monthly fee, a
signed intellectual property agreement and authorization for the Mailer ID or the
tracking number. The [API terms](https://developers.usps.com/node/3) limit use to
facilitating USPS shipping or mailing transactions and set request limits USPS may
change. This is an option for consumers with that access; it cannot provide an
anonymous default. Developer authentication is not integrated into this adapter.

## Rejected approaches

- Plain HTTP to the tracking page, with or without cookies: 403 before any content.
- Plain HTTP to the mobile `m.usps.com/m/TrackConfirmAction`: a 200 whose body is Akamai's
  sensor script, setting its `_abck` and `bm_sz` cookies, with no tracking in it.

## Limitations

- Browser access is intermittent: some sessions get only the challenge. That surfaces as
  `ChallengeError` so the router can fall back to universal providers.
- USPS judges the browser session more than the browser or its address: a new session's first
  read goes to the outage page, headed or headless, Chromium or Camoufox, and only some sessions
  are let through after that, and one let through can be turned away again. Until the service
  holds one, universal providers answer. Webshare's
  proxies refuse tunnels to USPS.
- The public page shows city/state/ZIP only: no address, signature image or photo.

## Testing

`npm run test:carriers:live -- carriers/usps` with
`USPS_LIVE_TRACKING_NUMBER` and `FLARESOLVERR_URL` set. The missing-browser check runs
without either.
