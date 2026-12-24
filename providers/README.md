# Universal providers

The universal providers follow parcels for many carriers at once: the aggregators
ParcelsApp, Ship24, 17TRACK and Postal Ninja, and UPU, the postal union's own data. The
library uses them as fallbacks, when a carrier has no dedicated adapter or its adapter finds
no history or only part of it. They are not carriers a user can select.

The aggregators run only when the caller names them in `providers` (`SCRAPER_PROVIDERS` for
the CLI and the server). UPU is on by default. Every eligible enabled provider receives the tracking
number. [universal.ts](universal.ts) owns the factories, the order and the provider names.

| Provider | Retrieval | Steps | Strength |
| --- | --- | --- | --- |
| [Ship24](ship24/README.md) | Signed anonymous JSON POST, local Chromium recovery | `direct`, `browser` | Fast, broad, carrier hints |
| [ParcelsApp](parcelsapp/README.md) | Anonymous form POST with postcode, TRAWL recovery | `direct`, `retry`, `trawl` | Fuller histories, destination legs |
| [17TRACK](seventeentrack/README.md) | TRAWL capture (compatibility build) | `trawl` | Per-leg multi-operator histories |
| [Ordertracker](ordertracker/README.md) | Anonymous JSON GET with the Android app's header | `direct` | Second HTTP source for a few large carriers |
| [Postal Ninja](postal-ninja/README.md) | TRAWL widget, then results page. Local Chromium is compact-only | `trawl` or `browser` | Alternative full histories (opt-in) |
| [UPU](upu/README.md) | Anonymous JSON GET | `direct` | Cheap last-resort postal history |

## Order

`universalPlan()` orders the eligible providers of one number in three steps.

1. **Coverage.** A carrier with results in [coverage.json](coverage.json) puts the providers
   with fuller history for it first, graded by [coverage.ts](coverage.ts). Neither speed nor
   load moves a provider ahead of one with fuller history.
2. **Speed.** Someone may be waiting for the answer, so among providers with equally full
   history the fast HTTP ones are asked before the browser ones and Ordertracker, which
   answer seconds later. A lookup nobody waits for says so with `background: true` and
   skips this step.
3. **Load.** Providers that are still equal share the numbers. Each number draws its own
   order, the same at every lookup, and a provider leads a part of the numbers in proportion
   to its `share` in `UNIVERSAL_PROVIDERS` ([plan.ts](plan.ts)). The share is large for a
   provider whose loss would cost little and small for one that several carriers have as
   their only source. Without a number, the largest share leads: **Ship24 → ParcelsApp →
   17TRACK → UPU**.

Selecting `Postal Ninja` adds it after the other aggregators, for a number no carrier is
named for and for a carrier whose evidence shows Postal Ninja history. Selecting `Track123`
adds it for the carrier a lookup is for, when it has a verified courier page for that carrier,
at the place its history there gives it. Ordertracker is asked only about the carrier a lookup
is for, when that carrier's feeds were checked ([feeds.ts](ordertracker/feeds.ts)). UPU needs a
checksum-valid S10 number and always stays last. Checksum-valid China Post `C…CN` and
`L…CN` numbers start with 17TRACK.

A consumer that counts its own lookups passes the counts as `observed`: for the lookup's
carrier and each provider, the parcels it returned history for and the parcels it had no
history for in a lookup where another source did. From ten parcels on, a count replaces the
tier the references give, so a provider that has history for most of a carrier's parcels
shares them with the others that do, and one that has it for none is no longer asked. The
consumer chooses the period it counts over; a provider left out returns once that period
holds no lookup of it.

[COMPARISON.md](COMPARISON.md) explains the order, and [COVERAGE.md](COVERAGE.md) compares
results carrier by carrier.

Each provider is asked once per lookup, with one exception. A provider that goes on reading
the carriers after a request hangs up has a `patienceMs` in [plan.ts](plan.ts), as Ordertracker
does. While other providers are left to ask, a lookup leaves it after that long, asks them and
comes back for its answer. The provider's first ask then fails with reason `still_reading` and
the time its read still takes as `retryAfterMs`, which `stillReadingMs(error)` reads. A
consumer with its own router gives the first ask `universalSourcePatience(source)`, keeps that
failure out of the provider's failures, and asks again through the same tracker with
`universalSourceBudget(source)`.

Remembering which provider answered for a parcel, resting
one that failed and capping how many lookups one receives in an hour are the consumer's job.
Peek's [routing notes](https://github.com/plhery/delivery-tracker/blob/main/docs/ROUTING.md)
show one way to do it.

## Reach

[reach.json](../docs/reach.json) records how many carriers an aggregator says it follows, with the
page that says so, and how many carriers 17TRACK's public carrier list lacks: the catalog's, the
couriers Ship24 has a page for that the catalog lacks too, and the parcel carriers in Track123's
public list that none of those has. `npm run reach` downloads the lists and counts again; a carrier
whose name or site domain is close to one in a list counts as listed.
The README's headline adds them to 17TRACK's count and rounds down to the 500. The aggregators'
counts are their own, and [the benchmark](../benchmark/README.md) holds what was measured.

## Shared behaviour

- `UniversalTracker.fetch()` tries providers in order until one succeeds, otherwise it
  throws `UniversalTrackingError` with every failure. `createTracker()` calls
  `fetchSource()` per provider, each under its own budget.
- Numbers are uppercased with spaces, dots and dashes removed, and must match
  `^(?=.*\d)[A-Z0-9]{4,40}$` or be six to forty letters alone. Every result must be bound to
  the requested number. A number of letters alone is an id a reader added that no carrier's
  rule claims, never one detection read from text: it is sent only without its carrier, or with
  `unknown`, and with one `fetchSource()` throws `invalid_input` with reason `letters_only`
  before any request. Ship24 answers a made-up one with HTTP 404 (`not_found`), ParcelsApp and
  17TRACK (code 400, no shipment) with no history.
  A USPS routing barcode is requested as its package identifier, without the `420`
  prefix and the recipient's ZIP code. A number of that shape without a single package
  identifier (a failed check digit, or a 34-digit barcode whose two readings pass it and
  the Mailer ID layout does not settle) is never sent, as typed or as either reading:
  `fetchSource()` throws `indeterminate` with reason `usps_routing_barcode` before any
  request. [ARCHITECTURE.md](../ARCHITECTURE.md) has the split rule.
  A placeholder number, such as zeros or 123456789 (`isPlaceholderNumber`), is never
  sent either: providers merge other shipments under it, so `fetchSource()` throws
  `invalid_input` with reason `placeholder_number` before any request.
  A number of seven characters or fewer is sent only with its carrier: many carriers issue
  numbers that short, and a provider's guess of the carrier can change between lookups, each
  time to another shipment's history. Without one, or with `unknown`, `fetchSource()` throws
  `NoHistoryError` with reason `short_number` before any request. ParcelsApp guesses even
  when given the carrier, and Ship24 and 17TRACK until they miss, so an answer that names
  another carrier, or none, is `NoHistoryError` with reason `unattributed_history`. Another
  network of the carrier's brand counts as the carrier, and so does the partner the answer
  hands the parcel to when it names the carrier's own leg too.
- A supplied postcode is passed to every provider; ParcelsApp and 17TRACK use it. The
  carrier's time zone is passed too. It is used only for scans with no trustworthy zone of
  their own. So is the carrier's catalog id: 17TRACK asks again for that carrier when its own
  detection finds no history from it ([its README](seventeentrack/README.md)).
- UI notices (postcode or country prompts, sign-in requests, "no information", ParcelsApp's
  check of the number's length), the
  recipient's delivery preferences and the drop-off place or delivery day they book, DHL's detail line "Keine weiteren Details
  erforderlich" ("no further details required"), 17FEIA's estimated departure and the
  flight DHLink, Intel-Valley or Mayi Yinfu book, written before the flight, never become
  events. Neither does a bracketed time or date with no words, a language's label with nothing
  after it ("(中文:)"), nor an entry whose wording
  no rule reads and that is dated within five minutes of the lookup: providers stamp their
  notices with the moment they answer. A result made only of input prompts raises `input_required`.
  A generic "On the way" beside a specific scan at the same instant and place, as FedEx
  writes it, is a copy of that scan and is dropped. A location that only repeats the scan's
  wording names no place and is dropped too, as is a Singapore Post status title given as the
  location, "Despatched to overseas (Country code: XX)": its country is the destination's, also on
  the despatch abroad. Cainiao's "Pending shipping by the
  seller" and the sentence of GLS's progress bar that points to the detailed tracking below
  keep no time when dated after the lookup: the seller's deadline and GLS's delivery estimate.
  Cainiao's "Last-mile delivery forecast", its order data sent ahead to the courier, keeps the
  stage of the scan before it, as do LM Parcel's record of the last-mile carrier's number, USPS's reminder to book a redelivery, its closed
  research case and DHL Freight's "Receiver notified", which does not say whether a delivery is
  coming or a parcel waits at a Service Point. A Cainiao step relayed with the carrier's note after it ("…, Carrier note: …")
  shows Cainiao's wording alone, as Cainiao's tracker does; the note is read only when that
  wording settles no stage. An Israel Post line headed by its office, or by the empty place it
  leaves there (", - The item has been received for shipping"), shows the step alone; the office
  becomes the location of a scan that has none, and the stage is read with it.
- `fetchSource()` treats a history in which no scan has an instant (only wall times with
  no known zone) as inconclusive: `indeterminate` with reason `undated_history`, so the
  chain moves on. UPU is exempt, because its local clocks are by design, and so is the
  history of a carrier that dates its scans by the day alone (`dateOnlyScans`), as Loggi does.
- `fetchSource()` reads one scan an answer gives twice in one minute, once to the minute and
  once to the second in the same words and place or with one place left out, as its copy to the
  second ([ARCHITECTURE.md](../ARCHITECTURE.md)): ParcelsApp gives YFH's scans at :00 with their
  place and Cainiao's copies of them at the second.
- Carriers word one delivery each their own way, so two deliveries at one instant are copies
  of one scan in any words. The scan keeps the copy that says more than a bare "Delivered",
  else the one with a place, and a place only the other gives.
- A scan keeps the carrier's wording and place, also when they name a PIN, an access or
  pickup code, a door number, a signatory or a courier and their phone. A host shows such a scan
  only to the parcel's owner (`hasPrivateDeliveryDetails`, `withoutChineseMobiles`). A postcode after
  a town or a branch is a part of the place ("Example Post Office, ZZ9 9ZZ"), and a delivery at a
  British postcode alone is there. A number alone, as UPU posting scans relay the sender's
  postcode, becomes the country its code names or no place. A place loses a country given twice, the destination's country a line
  appends to its warehouse in China ("Shanghai, United States"), and the town and ZIP code
  China Post's feed adds after a US facility's town and state.
- One wording-to-stage vocabulary serves all providers. Unmatched wording stays
  `pending` and never inherits the shipment's stage. A China Post scan a forwarder relays
  after its town and postcode ("示例市 100000, 中国邮政已收取邮件") reads as its wording does. GLS's "The parcel has reached the
  ParcelShop" is read by the scans around it: after a carrier scan the parcel waits for
  collection, before one it is the sender's drop-off. [status.ts](status.ts) declares it,
  with 17TRACK's sub-statuses, as the status map `statusMapAnswer()` asks for the scans the
  parcel app files under the carrier `unknown`.
- An acceptance in the words of an older scan, after a scan moved the parcel, is that scan
  made again, such as a misrouted parcel sorted a second time at its parcel center of origin,
  which 17TRACK files under its pick-up code each time. It reads as transit. A delivery or a
  return ends a journey, so a parcel posted again is accepted again.
- English return instructions and a return in progress remain exceptions. Completed
  return wording can mark sender delivery; starting the return cannot complete it.
- An exactly worded voided label ("Parcel Void", "Shipment voided") is an exception even
  when a provider files it as generic transit: it was cancelled before shipping. A
  relabel that mentions a void is not.
- 17TRACK and Postal Ninja name the carrier behind each scan in `reporting_carrier`. Postal
  Ninja stages a scan by that carrier's map where the map reads wording without a code whole
  ([status model](../ARCHITECTURE.md#status-model)).
- A wording rule can hold for one carrier only, or for the providers that relay its word in
  that sense ([core/status/scoped.ts](../core/status/scoped.ts)). Elsewhere the word keeps the
  shared reading.
- A carrier name reported by a provider is a hint. A consumer may try that carrier's
  adapter, and adopts the carrier only when that adapter confirms the shipment. A name is
  not proposed as `discovered_carrier` when the number fails a check digit that the
  carrier's adapter verifies before any request (`ADAPTER_CHECKED_RULES` in
  [shared/hints.ts](shared/hints.ts)), whatever other carriers' rules match it, because
  that adapter would refuse it as invalid input. Nor is FedEx for a number of any length
  its adapter refuses, such as an 18-digit SSCC a shipper prints. The postal union's feed, which an
  aggregator lists as "UPU" or "Universal Postal Union", is not a carrier: the hint comes from the
  names beside it.
- A carrier followed by its country, such as "BRT (IT)", names that carrier when the
  country keeps one clock and it is the carrier's clock or home. A brand followed by a
  country, such as "GLS (FR)", names the brand's one network there in the same way. A brand
  with a worldwide network, as DHL has DHL Express, or with two networks in the country, stays
  unresolved. So does DPD: its networks
  share one guest service that answers for any DPD parcel, and 17TRACK writes "DPD (BE)" for
  parcels DPD places in the Netherlands. Recognition names the network from DPD's current
  country for the parcel. Such a brand still names its network when that network's rules are
  the only ones of the brand to fit the number and it serves the country: "DPD (FR)" names DPD
  France for its `250` labels, which recognition cannot ask.
- Several names can be the legs of one journey, such as DHLink and SwiftX, its last-mile
  partner. When every name is in the catalog, the hint is the one carrier whose rules fit
  the number, or the one a preferred rule backs. When no rule fits, Cainiao, which follows a
  parcel under its delivery carrier's number, leaves the one carrier named beside it, such as
  MailAmericas for an S10 number only postal detection takes. Otherwise a carrier whose
  numbers all have a layout of their own (only high-confidence rules) was named for its leg,
  and the one carrier left is the hint. Beside Cainiao, which brings parcels from abroad under
  their delivery carrier's number, a bare brand names its network that delivers at home:
  "Evri Group" is Evri UK, since Evri International hands parcels to partners abroad.
  Plain "Evri" is Evri UK in any case: providers name Evri International in full or by its
  GlobalEco tracker.
- A bare brand none of whose networks fits the number names a group, such as "DPD Group"
  beside BRT, DPD's network in Italy. Beside a carrier whose rule fits the number, it leaves
  that carrier's hint; a name outside the catalog still leaves none. When a carrier named in
  full and a network the bare brand leaves to the number both fit, and no preferred rule
  backs either, the carrier named in full is the hint.
- A brand's network none of whose rules fits the number names the brand's network the
  number points to, as a bare brand would: ParcelsApp names DPD France for DPD UK's depot
  numbers with their check character, which DPD France's adapter refuses.
- A carrier whose name providers also write for a sister company names the sister whose rule
  fits a number its own rules do not: Postal Ninja's "FAN Courier" is FAN Courier International
  for that tracker's numbers.
- The names `Ship24`, `ParcelsApp`, `17TRACK`, `Ordertracker`, `Postal Ninja`, `Track718`, `Track123`
  and `UPU` are public, and consumers store them. Don't rename them.

## Shared implementation

- [shared/result.ts](shared/result.ts): input normalization, event construction, notice
  and privacy filters, wording classification, history projection.
- [shared/hints.ts](shared/hints.ts): reported carrier names to catalog ids, and whether
  a name is new to the catalog.
- [shared/scans.ts](shared/scans.ts): scan vocabularies of carriers whose labels providers
  relay (YTO, Paack's page labels, Emile's status texts, CDEK's leg labels, FIRST LINE's and JS
  Express's rows, Chunghwa Post's office and status, GFS Express's rows, and BRT's and GEODIS's labels): stage and stored wording of the carrier's own labels, original
  or translated, the place a label names beside its status, the return leg that follows a return scan, and the
  estimates a carrier lists among its scans (GFS Express's), which a copy leaves out as the carrier's own answer does.
- [shared/capture.ts](shared/capture.ts): TRAWL response decoding and capture errors.
- [core/runner](../core/runner/index.ts) runs steps and records telemetry.
  [core/errors](../core/errors/index.ts) holds the shared failure categories.

`TrackingCaptureError` and the `SeventeenTrack*Error` classes carry diagnostic
`reason`/code fields. TRAWL build and session-cache settings live in
[trawl](../trawl/README.md).

## Adding or changing a provider

- Keep the adapter, parser tests, fixtures and one README in its folder.
- Add the name to `UniversalSource` in `types.ts` and `shared/result.ts` and to
  `COVERAGE_SOURCES` in `coverage.ts`, or to `GRADED_SOURCES` for a provider asked about some
  carriers only. Register the factory in `universal.ts`, and give it a row in
  `UNIVERSAL_PROVIDERS` in `plan.ts`: its transport, its lookup budget, its share, `slow`
  for an HTTP one that answers seconds later, and `patienceMs` for one that reads on after a
  request hangs up and reports it as `still_reading`. A new name is a minor release, and consumers
  that store names have to accept it.
- Change a share only with evidence, and record the reason in
  [COMPARISON.md](COMPARISON.md).
- Add the provider's results to [coverage.json](coverage.json) with
  `scripts/coverage-probe.mjs`, then run `npm run generate` to rebuild the COVERAGE.md
  tables.
- Add the name to `SOURCES` in `scripts/benchmark-data.mjs`, and in `scripts/coverage-probe.run.ts`
  when it is not a comparison provider, and run the [benchmark](../benchmark/README.md) for it:
  `node scripts/benchmark.mjs probe --sources <name>`.
- Run the package checks.

Track718 is an opt-in source restricted to Juxi Express. The provider plan leaves it out, so it
answers only an explicit request. See [the scoped integration](track718/README.md).

[Track123](track123/README.md) is an opt-in source asked through a courier's own public page, so
only about the carrier a lookup is for, and only when that page returned history for the
carrier's public numbers ([couriers.ts](track123/couriers.ts)). Its guest flow uses no paid
API credentials.

[Ordertracker](ordertracker/README.md) is asked through the endpoint of its Android app, with the
header every install of the app sends. It merges the feeds that relay a carrier's scans, each on
its own clock, so it is asked only about the carriers whose feeds were compared with the
carrier's own tracking ([feeds.ts](ordertracker/feeds.ts)).
