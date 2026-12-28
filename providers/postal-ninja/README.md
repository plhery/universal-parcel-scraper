# Postal Ninja

Opt-in universal provider: selecting `Postal Ninja` in `providers` (`SCRAPER_PROVIDERS` for
the CLI and server) asks it after the other aggregators, whatever its rank in the coverage
evidence, because many of its international histories have no scan a consumer can place. Its lookups
take a browser session and rarely find a named carrier's parcel the others missed, so it is
asked about a carrier only when that carrier's [coverage evidence](../COVERAGE.md) shows its
history. A number no carrier is named for is where it most often has the only history, so it
is asked about every such number.
Through TRAWL it returns full histories, often with destination legs. Its scan times
have no zone: scans of a service whose clock is established are placed on it, and others
borrow a zone as a guess (see [Parsing](#parsing)). Persisted provider name: `Postal Ninja`. The results page needs a
handle from a verified lookup, which cannot be built from the tracking number, so the
link shown to users is the public form.

## How it works

One step, chosen by configuration, with a 45 s budget standalone and 30 s in the chain:

- `trawl` when `FLARESOLVERR_URL` is set. TRAWL's Camoufox passes the widget check on
  the production network. A failure moves on to the next provider without trying local
  Chromium.
- `browser` otherwise: local Chromium (`TRACKING_CHROMIUM_PATH`). It returns only the
  widget's first and latest scans, and automated Chromium usually fails the Turnstile
  check.

Both paths:

1. Open `https://postal.ninja/en/tools`, fill the official embedded widget, untick "save
   this parcel" so no stored parcel is left behind, and submit. The TRAWL
   [compatibility build](../../trawl/README.md) uses `#trawl-number=<number>`
   as its own marker to trigger that submission. It is not an upstream deep link.
2. The widget gets a Turnstile token and signs its requests:
   `POST /track/check` with `{tc, ds: null, lang}` returns `PROCESSING` and a handle.
   Then `POST /track/get` with `{hid, lang, t9n: true, mode: "GET", compact: true}` (plus
   one `AWAIT` if needed) returns only `firstEv` and `lastEv`.
3. TRAWL only: once a completed reply matches the number and its own handle, the same
   session opens `/en/track#/<hid>`. That page requests `/track/get` with
   `mode: "EXISTS"` and no `compact`, which returns the full `track.events`. The capture
   wait restarts within the original budget. The app accepts the new URL only when its
   handle is bound to an identity-matched capture.

The TRAWL path requires full history: a widget-only capture falls through to the next
provider. Compact replies are accepted only on the local Chromium path.

`/track/check` can end a lookup early. A matching `CHLNG_REQ` is a challenge error, and
a matching `UNTRACEABLE` is inconclusive. `FOUND`/`NO_INFO` stay intermediate while
`inProgress` is true, and a completed empty lookup is inconclusive. Replies for other
numbers or handles cannot end the lookup.
A number no carrier is named for can keep Postal Ninja searching its couriers past the
30 s chain budget. A capture whose newest reply for the number still says so with no scan
shown (`PROCESSING`, or `FOUND` still `inProgress` without an event) is no history yet
(`NoHistoryError`, reason `still_searching`). Any other capture without full history is a
capture failure.

## Protection layers

1. Cloudflare in front of the page and API: fresh Node requests get 403 with
   `cf-mitigated: challenge`.
2. Application check: the widget runs Turnstile (action `widget`) and sends the token in
   `X-RC-Token` with a `TSI` suffix. If that fails, the token is empty and the check
   returns `CHLNG_REQ`. The main entry form uses managed Turnstile (`check`, `TSM`) with a
   reCAPTCHA v2 fallback, which fails in automated sessions. This is why lookups go
   through the widget and then the results page, never the main form.
3. Signing: `X-TW-Sign` holds API version 6, a millisecond timestamp and a base64
   HMAC-SHA256 over `version;timestamp;JSON-body`, keyed by a constant in the public
   bundle. A valid signature does not replace the challenge token. The browser path
   lets the widget sign, so the adapter holds no signing constant.

## Parsing

- Identity: `status: FOUND`, `track.tc` equals the number, `track.hid` equals `hid`, and
  the state is `TRACKING`, `FINISHED`, `STOPPED` or `ARCHIVED`.
- `dt` has no zone, and its clock depends on the service that reports the scan (`ds`),
  not on where the scan happened. [clocks.ts](clocks.ts) lists the clocks established
  against the carriers' own instants on the benchmark's parcels:

  | Clock | Services | Evidence |
  |---|---|---|
  | UTC | Austrian Post, Correos de El Salvador, Intelcom, OnTrac, Poste Italiane, Raben | Austrian Post 9/9 scans, which post.at shows two hours later in summer; Poste Italiane 9/9 against its epoch times; Raben 9/9 against its epoch times, in Germany and Italy; OnTrac 14/14 on two parcels its API dates at −07:00 and −04:00; Intelcom 5/5; Correos de El Salvador's own tracker gives the same digits in UTC, and its arrival in San Salvador at 21:30:17 is UPU's 15:30 local |
  | One zone, wherever the scan happened | Swiss Post (Zurich), Singapore Post (Singapore), Australia Post (Sydney), Zhongzhou Logistics (Beijing); DHLink (Beijing) in a history GOFO Express reports too | Swiss Post's own scans on two items, to El Salvador and China; Singapore Post 9/9 on an item to China, with its Chinese scans; Australia Post's scans in the UK on an item to Australia, eleven hours after the instants its tracker gives; Zhongzhou's copy of GOFO France's first scan is GOFO's own instant at Beijing's wall clock, and DHLink's scans on that parcel share its seconds, as DHLink's tracker dates a GOFO parcel's scans on Beijing time |
  | One zone per network, by destination | GOFO Express: US Los Angeles, FR Paris, IT Rome | 20/20 on two US parcels, with New Jersey and New York scans; 7/7 on a French parcel and the newest scan of a YunExpress parcel GOFO delivered in France; GOFO Italy's label on its own +01:00 |
  | The scanning office's | An Post Ireland, CTT Express, Correos de España, DHL Parcel Netherlands, DPD, DPD Poland, DPD UK, GLS, Hermes Germany, MRW, Nova Poshta, Packeta, Poczta Polska, PostNord, Posten Norge, UkrPoshta | Domestic parcels in their countries, `DPD` on the Polish, German and Spanish networks; UkrPoshta's Ukrainian scans of an item to China |
  | The scanning office's, named by its location | FedEx, UPS | UPS 12/12 on two parcels across Eastern, Central and Mountain time; FedEx 16/17 on two parcels from Washington to Florida and from Ohio to Kentucky |
  | Each place's along the way, dated as the carrier's adapter dates its own | Kerry eCommerce (KEC eCommerce) | 8/8 on a parcel from Hong Kong against KEC's feed, which states no zone for them; Hong Kong's clock put its scans abroad hours off |

  Every other service's clock is unknown, but for Cainiao's steps in China (below) and
  Anjun's delivery in Brazil: its round, failed or completed delivery and pickup point's hold
  come at the wall clock Anjun's own tracker gives them, to the second, which is Brasília's,
  so they are read on São Paulo's clock rather than the Shanghai zone routing passes for
  Anjun. Its other scans borrow a zone like any other service's. Two
  services also relay scans at another clock. Swiss Post relays the destination post's arrival, customs, sorting and delivery
  scans, which name no place, at that office's clock: a delivery round UPU and Correos de
  El Salvador date 12:26 in San Salvador (18:26 UTC) comes as 12:26. They are read on the
  destination's clock when it keeps one, else on Zurich's, the last guess. Correos de El
  Salvador keeps its copies of the origin post's scans, marked "(outbound)" or "(received
  by EDI)", at the origin office's clock (Geneva's departure at 12:20), read on the
  clock of the country the S10 number ends with when it keeps one; otherwise they borrow
  one, from its other copies first.
  Correos de España's copies of an origin post's scans are at that post's clock too
  ([Correos](../../carriers/correos-spain/README.md)), but Postal Ninja translates their
  wording, so they cannot be told apart and are read like its own scans.
  DHL Germany gives each scan's office wall clock read on Berlin's and written in UTC: Royal
  Mail's customs scans in Milan at 00:01 and 23:06 came at 22:01 and 21:06, its departure from
  Belfast at 00:11 British summer time at 22:11, and Swiss Post's posting at 10:05 Zurich time at
  08:05; an Australian office's departure and DHL's own scans in Germany fit the same reading.
  Its scans to the minute are read back on Berlin's clock. The rows of DHL's own feed keep their seconds and
  are on Berlin's wall clock already: read back, they came an hour after DHL's own. Its copies of
  the postal union's records, which name the office by its UPU code (`ITMILR`), are placed on
  that office's clock in any history; a scan that names none borrows a zone like any other.
  Postal Ninja copies the same records under other posts ("Correios do Brasil", "China Post") and
  again under "Global Track & Trace", all at those digits: the [union's feed](../upu/README.md) states every
  office's wall clock at Central European time's offset, and the reply has the instant in UTC. A scan
  with the union's name of the event and an office's code is read the same way under any service. The
  code's country is on the item's route, or the office is a transit one: a town in capitals can look like a code.
  The record of the posting can name the post office by its postcode alone: under a service other than the issuing post,
  it is on that country's clock, if it keeps one.
  Brazil keeps several clocks, so an office of exchange in São Paulo, Rio de Janeiro or Curitiba is
  placed on Brasília's, and a post office there borrows it.
  Read on a carrier's zone they borrowed, Royal Mail's London time, the copies came hours early
  and showed beside Royal Mail's own, and DHL's scans in Germany an hour early on Berlin's.
  On an item bound for Australia or the United States, Royal Mail's scans after the one leaving
  the UK are the destination post's. Royal Mail labels its offices' wall clock with one offset per
  country, +09:30 and -05:00 ([Royal Mail](../../carriers/royal-mail/README.md)), and Postal Ninja
  gives that instant on the UK's clock: its "Item Received" at 00:34 was Australia Post's arrival
  at customs at 10:04 Sydney summer time. Those scans keep the wall clock under the label, since
  both countries have several zones.
  Spring GDS's scans are PostNL's feed ([Spring GDS](../../carriers/spring-gds/README.md)), and
  Postal Ninja gives their `dt` as the feed has it: the scan's local time for most, and UTC for
  the label's creation and the processing record without a place, which PostNL stamps in UTC to
  the minute and Postal Ninja relays in PostNL's words. On a Spring GDS item it names some of
  those scans "PostNL", at the feed's digits alike, and their customs and acceptance stamps, which
  the feed dates in UTC to the fraction of a second, keep their UTC digits and seconds. An
  acceptance dated to the minute is a local scan. Cainiao's copy of such
  a stamp has the same digits to the second and is read as that instant. Postal Ninja used to
  read the feed's local times as UTC and show them on Amsterdam's clock, and it keeps those
  former copies beside the new ones: a sorting scan at 14:18 Dutch time came at 14:18 and at
  15:18. A scan to the minute whose service gives its wording an hour earlier in winter, or two
  in summer, is such a copy and is dropped. On a lookup for PostNL itself, its scans keep their
  digits. On a lookup for another carrier, PostNL's scans are the feed's too: those in the
  Netherlands are on Amsterdam's clock, and its export record ("Shipment is ready for
  transport to the country of destination") to the second is a UTC stamp. On a Dutch item to
  Russia, read on the Moscow clock routing passes, the receipt came two hours before Russian
  Post's acceptance and the export record three hours before its despatch. PostNL's copies of
  the destination post's scans, from the arrival in the country to the delivery, are on the
  destination's clock when it keeps one, Moscow's for Russia, as PostNL's adapter reads them: read on Amsterdam's, Russian Post's
  arrival came two hours late.
  Cainiao's scans keep its feed's wall clock, each at its site's, as Cainiao's own offsets
  showed on two parcels. Its steps in China, from the seller's to the departing flight, are
  read on China's clock by their wording ([clock.ts](../../carriers/aliexpress/clock.ts)),
  with the sorting centre's town in brackets before some, whatever the parcel's carrier: read on the Zurich clock routing passes for a Swiss Post
  item, they came six hours late. Its steps in the destination, from import customs to the
  delivering carrier's round, are read on the destination's clock when it keeps one: on a PostNL
  item to the UK, read on the Amsterdam clock routing passes for PostNL, they came an hour before
  Royal Mail's own scans. The customs' start on parcels to Australia and New Zealand is on China's
  clock, as Cainiao's feed states it. Its arrival at the linehaul office is on Central European time on
  a parcel to Europe and on the destination's clock elsewhere. Its scans at the
  transit hub, between the two, borrow no zone from either. "Update from carrier", its notice
  without its content such as the forecast of the last mile, is on the clock of its scan before it.
  4PX's scans in China are in UTC: its pickup at 21:08:31 on 4PX's own +08:00 came at
  13:08:31, and read on the Berlin zone routing passes for the DHL Germany parcel it went on,
  an hour early. They are placed by the country their location names, in any history, and its
  scans that name no place, such as the order data received, borrow that clock.
- A fixed or network clock places its service's scans in any history. A local clock
  places them only in a full history that service reports alone, and for an S10 item
  one whose origin is its destination (`destCn`): beside other services, a service relays
  their scans at other clocks (PostNord gives PostNL's Dutch scans four hours ahead, DHL
  Germany an origin post's scans at clocks that vary by origin). Its zone is the
  destination's, else the service's (`courierZone`, as Ship24 reads its couriers'), else
  the zone routing passes for the parcel's carrier, else that of the one country the
  carrier serves (BRT's Italy). A destination on another clock than the service's may be a
  parcel that crossed a border, and establishes none. A compact widget reply's two scans
  cannot show that one service reports the whole history.
- FedEx and UPS are also placed only in a full history they report alone, each scan by
  the US state or Canadian province its location names before the country ("Atlanta, GA,
  United States"). A state with several zones is read in its majority zone, as Ship24 reads
  its own: FedEx's scan in Jacob City, in the Florida panhandle on
  Central time, came out an hour early. A location without a state ("United States") or
  without a country ("Chicago, IL") establishes no clock.
- A carrier's home is no clock by itself: Poste Italiane's scans are UTC, two hours off
  Rome time in summer, and the consolidators the catalog files under China report their
  destination scans at the destination's clocks.
- USPS keeps the scanning facility's clock in any history, as its own tracker does: on
  spring GDS items, its scans at California facilities came at their Pacific digits, and
  read on the Amsterdam zone routing passes for spring GDS they came eight and nine hours
  early. Each is placed by the state its location names, as [USPS's adapter](../../carriers/usps/clock.ts)
  reads it, UPS's facility scan of a Ground Saver parcel in that feed on Eastern time when the
  reply lists the full history, and one that names none borrows from those that do. With none to borrow from it
  keeps its wall time rather than a routing zone outside the US and the territories USPS
  delivers in, such as Puerto Rico and Guam. A mailer's label
  ("Shipping Label Created") is on its facility's clock too, as USPS's adapter reads it.
- Japan Post keeps the clock of the office that made the scan in any history, abroad too, as
  [its own tracker](../../carriers/japan-post/README.md) does: a scan is placed by the prefecture or the
  country its location ends with. Read as UTC, a scan in Tokyo came nine hours after Japan Post's own.
- Known clocks that are not established: DHL Express keeps each facility's clock, but
  names its newest US and Canadian scans without their state ("MARSHALL-USA"); Australia
  Post, Canada Post and Correios do Brasil keep the scan's clock in countries with
  several; New Zealand Post relays China Post's scans at Chinese time; 4PX gives US scans
  twelve hours early. Russian Post's scans come with a UTC
  suffix on the office's wall clock: an acceptance and a delivery at +03:00 and +07:00 came
  at the same digits. The suffix is dropped, and the scans are read
  as those of an unknown clock, so an office east of Moscow is read on Moscow's. On an item
  from abroad, its copies of the sending post's acceptance ("Done. Accepted at the post office")
  and despatch ("On the way. Shipped from the Netherlands") are on the clock of the country the
  S10 code ends with, if it keeps one, as Russian Post's own feed states them.
- A scan without an established clock borrows a zone, so that a reply whose newest scan
  names no place still has a dated newest scan: that of the nearest earlier scan of the
  same service with an established clock, else of the nearest later one, else the zone
  routing passes for the parcel's carrier, else, in a history the service reports alone,
  the one the service's name gives (`courierZone`). This is a guess. On the benchmark's
  parcels it was right for UPS's label scan, three hours off for FedEx's "Shipment
  information sent", which is at the shipper's clock, and two hours early for DHL Germany's
  copies of UPU's record of a Swiss Post item, which are in UTC, read in Zurich time. The
  destination's own carrier borrows no routing zone outside the destination for a scan of its
  own: Canada Post's delivery of a Royal Mail item came five hours early on London's clock. A
  scan with no zone to borrow keeps its wall time as `local_time`; an explicit offset is
  kept as it is. A scan read on a zone names it beside its instant (`time_zone`), with how
  it was chosen (`time_zone_basis`): its place, a neighbouring scan's, the destination's or
  the carrier's clock. A UTC stamp is the instant itself and names none.
- A scan whose hour is unknown keeps its wall time whatever its zone. A scan dated
  without a time is written as midnight (FedEx's pickup, Geodis's departure). UPS dates
  its scans between midnight and 1 a.m. at 12:xx (its arrival in Lenexa at 00:25 is
  12:25, and a departure from Atlanta at 00:12 comes after the delivery), so its 12:xx
  scans are not placed, except a delivery, which is read as afternoon (12:59 in Dubois,
  Wyoming). A scan of Sending's, GLS Italy's or Israel Post's at midnight, a step they date by the day alone,
  keeps its day, as their own adapters keep it.
- GLS's page heads its tracker with the arrival, "Delivered on", which Postal Ninja lists as a row
  of its own beside the scan it is taken from. GLS gives it for a parcel left at a ParcelShop
  too, so it is left out when a scan of the same minute says what happened.
- Once every scan has an instant, scans are ordered by it; otherwise the provider's order
  is kept, because wall times cannot be sorted against instants. If the newest scan has no
  instant, `last_update` is null, and a history with none at all is inconclusive through
  `fetchSource()`.
- A scan keeps its place (`loc`), read as every provider's (`place()`): a label that names none is left
  out. Its clock is read from `loc` as it came.
- A pickup deadline is no scan, and is left out: one named so (PostNord's "Last day to
  pickup", Posten Norge's "Last day for retrieval"), or any row dated more than an hour
  after the reply's `lastFetch`. A wall time counts as after it only when it is that late
  in every zone, up to UTC+14.
- The services that reported the scans (`ds`) are the reply's carrier names, hints as other
  providers' are ([providers](../README.md)): a single catalog carrier among them, such as
  Raben, is the `discovered_carrier` even where no detection rule claims the number. Each
  scan names its service in `reporting_carrier`. Postal Ninja relays the service's wording
  without its code, so a scan is staged by that carrier's map where the map reads wording
  whole (`relayedWordingStage()`), as PostNL's domestic labels are: the shared rules read
  "Driver is en route" as in transit. A map that reads such wording by keywords is not
  asked, since Royal Mail's would read a redelivery request after a missed delivery as an
  acceptance. Other scans go through the wording rules every provider applies. A line's
  "Received by carrier", which those rules read as transit, is the acceptance when no scan
  moved the parcel before it.
- `track.destCn` is `destination_country`. `track.toAddress` is never read. At most 1000 events.

## Rejected approaches

- Pure HTTP: signed check/get calls are challenged by Cloudflare locally and from
  production. Replaying fresh `cf_clearance` cookies with the same User-Agent still gets
  403.
- Signed full-mode `fetch` inside the verified browser: works, but the results page
  already makes that request.
- The same flow without the pages (a Turnstile token for the widget's site key on a blank
  document, then signed check and get calls sent from it): no faster. Turnstile takes
  longer to give its token there than in the widget, more than the two page loads save,
  and the helper would hold the signing constant.
- The RapidAPI integration (`IrisKoBar/app_delivery_tracking`): a separate paid service.

## Testing

`npm run test:carriers:live -- providers/postal-ninja` with
`FLARESOLVERR_URL` set: two successive lookups of a public reference, and a synthetic
untraceable number that must stay inconclusive. The local Chromium path is covered by
`testing/universalScrapers.live.test.ts` with `TRACKING_CHROMIUM_PATH`. Unit tests use
synthetic [fixtures](fixtures/README.md).

A service joins [clocks.ts](clocks.ts) on evidence only: its wall times set against the
instants the carrier's own adapter or website gives for the same scans, on more than one
parcel where possible. Raw replies can hold recipient data; keep them outside the
repository.
