# 17TRACK

Browser-only universal provider. It splits multi-operator journeys into per-leg
histories, often including the destination postal operator, and reports carrier names.
It runs after Ship24, except for checksum-valid China Post `C…CN` and
`L…CN` numbers, which start with it (reason in [COMPARISON.md](../COMPARISON.md)).
Persisted provider name: `17TRACK`. The folder is `seventeentrack` because an import
path cannot start with a digit. Link shown to users:
`https://t.17track.net/en#nums={number}` (it follows the app language).

## How it works

One step, `trawl`, with a 30 s budget:

1. TRAWL (`FLARESOLVERR_URL`) loads the tracking page (`skipHttp`, up to tier 3) and
   captures `https://t.17track.net/track/restapi` replies with a 15 s settle window.
2. A matching empty reply that asks for a postcode becomes `InputRequiredError`.
   When supplied, TRAWL skips the optional demo tour and submits the site's postcode
   form. Its normal handler signs the request and retains the detected carriers.
   Captures mark whether that exact request included the postcode; an older browser
   service that ignores it returns a transport error instead of claiming a retry.
   A reply whose form has no postcode field, as when 17TRACK detects no carrier for the
   number, or also requires another field offered nothing to submit and stays no history.
3. Bodies are parsed newest first. Shipment code 100 means 17TRACK is still polling, so
   the loop continues and remembers the last typed failure.
4. A completed, identity-matched `NotFound` with no rows becomes `NotFoundError`. Another
   completed reply without a scan to place is an answer about the number too, whatever the
   polling replies before it: `no_usable_scan`, or `undated_history` when the zone of
   the latest scan's clock is not known.
5. If nothing parses, the last typed lookup failure is thrown, so a verification wall
   is never reported as an empty capture. Without one, the error says what happened:
   `capture_missing` (nothing captured), `capture_unreadable` (unreadable body) or
   `history_missing` (replies without history). These are indeterminate and say nothing
   about the shipment.
6. 17TRACK picks the carrier from the number, and for some carriers it picks another one
   (GLS France's numbers read as GLS's group service, which shows one scan, DPD Poland's
   as DPD Germany) or none. When the parcel's carrier (`TrackingInput.carrier`) is listed
   in [carriers.ts](carriers.ts) and the first answer has no history, is still polling when
   the page settles, or has none from that carrier, the page is loaded again with 17TRACK's
   key for it (`&fc={key}`), as a visitor picks a carrier on the page. That answer is kept when it has at least as many dated
   scans; otherwise the first one stands. An `undated_history` stands without a second load, since the carrier's older scans
   would hide the latest one. It needs 5 s of the budget left. 17TRACK reads some
   carriers for longer than a lookup lasts, SkyPostal for one, and has the history for a later
   ask: when the first answer found nothing, such a lookup ends as pending (`lookup_pending`),
   not as one without history.

This needs the pinned TRAWL compatibility build ([ops/trawl](../../trawl/README.md)).
TRAWL 1.3.1 ignores capture requests. Stock 2.0.1 refuses compressed bodies and can
finish before polling completes. The compatibility build captures the browser-decoded
JSON and waits through code 100.

A cached page can come back as HTTP 304 and still carry a fresh API reply.
[shared/capture.ts](../shared/capture.ts) accepts 304 for capture flows and validates the
captured bodies instead.

## Provider codes

Swiss Post's exact vehicle-loading label refines 17TRACK's generic transit bucket into
out-for-delivery, and its "Registered", the sender's data before Swiss Post has the item,
into registered. Other operators' "Registered" can be an acceptance, so it stays with the
shared rules. China Post's exact final and import customs labels ("已试投/投递失败",
"送交境外进口海关"), which 17TRACK files there on any leg that copies them, take the stage
their wording gives, and so do InPost's UK lines, the parcel on its way to InPost and then
"We have your parcel", its acceptance. The reported provider code is preserved.

Codes -11, -13 and -14 mean interactive verification. Shipment code 100 means polling.
A matching code-400/null-shipment reply means no history, unless its parameter metadata
requires a postcode the caller has not supplied. The metadata is the form of the carrier
17TRACK picked, so a form that also requires another field is no postcode prompt: for
PostNL, 17TRACK requires a destination country (its pattern rejects an empty value) beside
an optional postcode, and a postcode alone cannot complete it. An optional postcode is no
prompt either: the four the benchmark met (DPD France, GEODIS, and The Courier Guy numbers
17TRACK took for GLS) were parcels no source had, and 17TRACK returns those carriers'
history without a postcode when it has it. Modern `params_v2` takes
precedence over legacy `param` and `params`. Optional postcode metadata never suppresses
usable history.
A completed postcode submission that still has no history stays `no_history` rather
than asking again. A code-400 reply can list the carriers 17TRACK hesitates between
(`extra[].multi`); it is still no history. Other non-200 codes, including envelope-level
400, mean lookup unavailable.

Shipment code 402 is 17TRACK's monthly cap on USPS lookups ("USPS tracking requests are
limited due to policy changes"), and the page offers a paid plan. Once the browser
service's address has spent it, every USPS number answers 402, while a fresh address still
gets history. It is inconclusive (`IndeterminateError`, reason `usps_quota`), not lookup
unavailable: it says nothing about the shipment, and other carriers are not capped, so a
host that cooled 17TRACK down for a transport failure would lose it for every carrier.

Shipment code 403 refuses a guest the carrier 17TRACK picked for the number, Royal Mail's most
of all, and comes back on every ask. It is no history (`NoHistoryError`, reason
`carrier_refused`), not an outage, for the same reason as the USPS cap.
[Routing](../COVERAGE.md) does not ask 17TRACK about Royal Mail's own numbers.

Routing needs these distinctions for its cooldowns. Sentry keeps `reason`,
`providerCode` and `meta.message` (truncated to 120 characters), because code 400 is
intermittent. A no-history reply proves neither an invalid number nor an unsupported
carrier.

## Parsing

- Exactly one shipment must match the requested number. Demo numbers and ambiguous
  replies are rejected.
- Goodluck Courier Service's leg is left out where it holds other customers' consignments
  ([why](../../carriers/goodluck-courier/README.md)); alone, it is no history.
- Stages come from the exact `sub_status` map in [status.ts](status.ts) first. It works
  when `stage` is null or the description is Chinese, and a stage it gives is credited to
  the map (`carrier_map`). Then come the declared stage and the shared wording rules. `Exception_Returning` is not a completed return.
  Nor is `Exception_Returned` on a scan that asks to collect the parcel at a station: it waits there for its sender, so the
  return is under way until the sender has it.
  `InTransit_LocalPickedUp`, which no specification lists, files the destination's last mile receiving the parcel
  after the hand-over, such as BFE's receipt in Argentina; like `InTransit_Other`, it gives transit only to wording
  that no rule reads.
  `Exception_Delayed` files a parcel still on its way, such as USPS's notice that delivery moves to the next
  business day, so it too gives transit only to wording that no rule reads.
  Once a scan has told the return, a later scan filed under it that its wording reads in transit, such as DHL's
  arrival at a parcel centre on the way back, is a leg in transit.
  17TRACK can file the acceptance under its generic transit, or under its stage name alone, before it files it
  under `InTransit_PickedUp`: USPS's "USPS in possession of item", the parcel's only scan after its label. Read in
  transit, it put the parcel a step ahead of the carrier's own answer, which a later check then took back. A scan
  filed there that its wording reads as the acceptance is the acceptance until another scan moved the parcel; after
  that, such wording is a later leg's pick-up, in transit. Shouwu's warehouse scans ("Arrival processing center",
  "Package processing completed"), which 17TRACK files under transport arrived and generic transit, are the
  acceptance, as Shouwu's own map reads them.
  17TRACK keeps the round's code on Poste Italiane's movements after a round, such as "In transito, la
  spedizione è in transito" (the page's milestone, then the movement). Poste's own map reads them there,
  but for the return's codes: Poste words the way back as the way out.
  "Goods issue at sender.", DPD's record of the sender's warehouse booking the parcel out, comes
  under generic transit too: it is registered, as DPD Germany's own map reads it.
  `InfoReceived` yields to scans 17TRACK files under it: Correios Brazil's posting ("Objeto
  postado") and its export unit abroad receiving the item, and a USPS shipping partner picking
  the item up or arriving at or leaving its facility before USPS has it, and "Shipment arrived at
  facility" in the partner feed WhatsShip relays for some orders.
  `OutForDelivery_Other` yields to a customs step or release in the wording, such as China
  Post's "Import allowed by destination customs" filed under the round, and to a leg between
  offices, such as Poczta Polska's "In transport" and "Arrival at inward office of exchange" on
  a parcel's way back or Qiaojie International Logistics's "Parcel received by Transit Facility."
  at its US hubs, and to a Chinese parcel kept at a station or locker for collection, such
  as J&T China's "快件已由…快递员…送达菜鸟驿站暂存", which reads as waiting for pickup under
  `Delivered_Other` too, and to a Chinese attempt that ended the round, such as China Post's
  "收件人详细地址待确认，待…与收件人再次联系", or Israel Post's in Hebrew ("התבצע נסיון מסירה"), a failed
  attempt. An item Israel Post keeps for its recipient at a unit or a shop ("… - הגיע ליחידה לשם מסירתו לנמען",
  "… - נשלח מסרון הגעה ליחידה") waits for pickup, under that code or a transit one. JD Logistics's rows under it read as JD's own map reads them: fresh goods delivered
  ("您的生鲜快件已送达，签收后…"), and a new delivery time or the arrival at the delivery station
  in transit. `Delivered_Other` also yields to such a leg and to the delivering office's
  arrival, as HuaHan files its copies of USPS's "Arrived at USPS Facility" and "Arrived at Post
  Office" before the round, to a transit warehouse sending the parcel on under a new number
  ("将由中转仓换单发往目的地"), and to a drop at a pickup point, as GLS's "delivered at the
  ParcelShop", which waits for pickup. USPS's "delivered to a parcel locker" stays the delivery:
  that locker belongs to the recipient's address.
  Shipment-level `Expired` is never a scan and never means lost.
- Times: `time_utc`, else `time_iso`, and both must carry an offset. When both parse but name
  different instants, `time_iso`, the clock and offset 17TRACK shows, wins: on India Post's legs
  `time_utc` lands 30 minutes after it. Rows with neither are dropped and counted in
  `undated_event_count`, and so are rows whose `time_raw` has no date: 17TRACK can fill their
  `time_iso` with a placeholder such as `01.01.2000, 00:00` (DPD Germany's rows for a parcel
  from abroad). A malformed non-empty timestamp is a schema error. Retrieval time is never
  used as a scan time. A row the carrier dates by its day alone keeps that day as `local_time`,
  with no time: one whose `time_raw` has a date and no time, which 17TRACK still shows at
  midnight, and the sender's information (`InfoReceived`) at exactly midnight, as Swiss Post's
  "Creation date" and GLS Italy's "created by the sender" come.
- 17TRACK sometimes adds the offset itself (`time_raw.timezone` is null), and it can be
  wrong: for one parcel, the China Post leg put `+08:00` on the same wall clock that
  USPS reported at `-07:00`. Each event keeps `provider_time_iso`, `time_provenance`
  (`provider_inferred`, `carrier_reported` or `unspecified`) and the reporting carrier's
  name and key, whatever zone the rules below read it on. A leg whose name is too short to
  tell its carrier takes the catalog's name by its key ([carriers.ts](carriers.ts)):
  Xuchuan International Logistics' (191903), which 17TRACK names XC. A row read on another zone names
  it and how it was chosen (`time_zone`, `time_zone_basis`): `place` (its location, or the
  side of the border its words name), `neighbour` (a nearby scan's), `destination` (the
  recipient's country) or `carrier` (the leg's own clock). UTC is named by none. Other rows
  keep 17TRACK's reading, and mirrored scans from two operators are not deduplicated. That is why a scoped China Post success skips
  timestamp-based shadow comparisons.
- Where it adds the offset, 17TRACK uses its zone for the carrier at that zone's offset on the
  day it looks, not on the scan's: after October's change it put `+01:00` on BRT's July scans
  and on DPD Germany's and Correos Spain's September scans, which it had labelled `+02:00` in
  summer. A row no rule below reads, labelled with its zone's offset at lookup time while the
  scan's own date keeps another, is read on that zone's clock at its own date. The zone is the
  leg's country's when that keeps one clock, and Central European time for GLS (carrier key
  100005), whose leg names Great Britain. Any other label stays.
- DHL Express scans carry the facility's clock in `time_raw`, and 17TRACK puts one offset
  on all of them, so a scan in Shenzhen gets the destination's. They take the zone the
  [DHL Express rule](../../carriers/dhl-express/clock.ts) reads from their location
  instead. A scan the rule cannot place is counted in `undated_event_count`, and when it
  is the reply's latest scan the reply is inconclusive.
- USPS's leg (carrier key 21051) shows USPS's wall clocks, each the scanning facility's.
  A row given to the second can name USPS's zone in `time_raw`, and keeps it. On a row
  without a zone, 17TRACK puts an offset it guesses from the scan's state: right in Arizona, but
  `-05:00` in Indiana, which keeps Eastern time, an hour late against USPS's own page. A row
  whose place names its state or gives a ZIP code is read in that state's zone, as the
  [USPS adapter](../../carriers/usps/README.md) reads it, and UPS's facility scan of a Ground
  Saver parcel in that feed on Eastern time. A row with no place, or with the
  country alone, gives no state: it keeps USPS's wall clock as `local_time`, as the USPS
  adapter gives it, so a consumer dates both copies alike. A row placed abroad, such as an
  origin post's acceptance in "CHINA", is read on that country's clock, or its town's, as the
  USPS adapter reads it; 17TRACK's US offset put it half a day late. In a country of several
  clocks it keeps its wall clock. USPS's "JAMAICA" alone is its service centre at JFK. A place
  that names no state, but a town the gazetteer finds, is read on that town's clock, as USPS's
  own copy is dated: 17TRACK labels "SOUTH HOUSTON PROCESSING CENTER", on Central time, with
  Eastern time. A place the gazetteer does not find keeps 17TRACK's reading.
  A step USPS dates by its day alone, such as a label printed at a post office, comes at
  midnight under 17TRACK's offset; it keeps its day as `local_time`, as on USPS's page. A
  USPS scan at exactly midnight is read the same way.
- JS Express's leg (carrier key 190199) keeps the offset JS Express states. Its copy of USPS's
  feed to the second is on UTC under the destination's offset, so read, USPS's scans came five
  hours late, after 17TRACK relayed them. Its rows are read on the clocks the
  [JS Express adapter](../../carriers/js-express/README.md) reads them on, its sea line's notes on
  Beijing's clock among them, and a step that adapter leaves out because the parcel's scans
  contradict it is left out here too. 17TRACK files every row of JS Express's feed from the warehouse on
  under the delivery round: such a row takes JS Express's map, so USPS's legs between facilities
  and the sea line's steps are in transit and its forecasts move nothing. A customs step that map reads
  as on the way, as the export clearance in China is, is in transit here too. Its rows at an airport's
  code are on the airport's clock, whatever offset stands beside them: JS Express states an
  airport's summer offset all year, `-04:00` at JFK in December. A town's summer offset in winter
  is set aside the same way, as is that of any other leg at an airport's code, and its rows at "US"
  alone are on New York's clock.
- BRT's leg (carrier key 199997) shows its "FOR DELIVERY" round, which BRT's page dates by
  its day alone, at midnight; it keeps its day as `local_time`.
  FedEx's leg (100003) shows FedEx's pickup, which FedEx sends at midnight with no offset, the
  same way; it keeps its day, as the [FedEx adapter](../../carriers/fedex/README.md) does.
- Correos de Chile's leg (carrier key 3101) shows its wall clocks, and 17TRACK labels them
  `-04:00`, Chile's offset outside summer time, in summer too: an hour late against
  Correos de Chile's page and Correios Brazil's copies. That leg's `time_raw` is read on
  Santiago's clock, unless its place names a country on one clock.
- Anjun Express's leg (carrier key 191915) shows Anjun Express's wall clocks, and 17TRACK labels
  them `-04:00`: an hour late against Anjun Express's own service in the states on Brasília's
  clock. A row is read on the clock of the place it names (`Town / UF`), or its state's when the
  town is not found; one with no place keeps its wall clock in `local_time`, as the
  [Anjun adapter](../../carriers/anjun/README.md) gives every scan.
- Neighbour Express's leg (carrier key 100864) shows Neighbour Express's wall clocks, and 17TRACK
  labels them `+00:00`: hours early against the offset Neighbour Express's own service states. A
  row is read on the clock of the province its place names (`Canada/ON/Town`); one that names none
  keeps its wall clock in `local_time`.
- SkyPostal's leg (carrier key 100149) shows SkyPostal's wall clocks under the offset of the
  country each row names. The flight, the landing and the customs entry are read on Miami's clock,
  as [SkyPostal's adapter](../../carriers/skypostal/README.md) reads them, so that a step both tell
  has one instant. The airline's hand-over, the release and the partner's rows keep 17TRACK's
  reading, and so does the customs entry where the airport's operator tells the hand-over.
- DPD China's leg (carrier key 101032) shows DPD China's wall clocks, each the scanning
  facility's, and 17TRACK labels them all with China's offset: its scans at the destination came
  hours early. Its rows are dated by their place as [DPD China's adapter](../../carriers/dpd-cn/README.md)
  dates its own scans; one its place does not date keeps its wall clock in `local_time`.
- Purolator's leg (carrier key 100042) shows Purolator's wall clocks, and 17TRACK labels them all
  `-06:00`: so read, a scan in Ontario came an hour after Purolator's own row of it. A row is read
  on the clock of the town or province its place names (`TORONTO, ON, CA`); one that names none
  (`PUROLATOR, CA`) keeps its wall clock in `local_time`, as the
  [Purolator adapter](../../carriers/purolator/README.md) gives every scan.
- Alibaba.com Logistics' leg (carrier key 191193) shows each row's wall clock where it happened, and
  17TRACK labels them all `+08:00`: so read, its copies of La Poste's scans came seven hours before
  La Poste's own rows of them. A row placed abroad (`FR`, or a post office's name) is read on that
  place's clock. The hand-over to the main line names the destination before the flight leaves, and
  stays on China's.
- DPD Group's leg (carrier key 101108) shows DPD Germany's wall clocks, and 17TRACK labels them
  `+00:00`: DPD's data centre booked an order an hour after DPD Germany's own row of it. A row is
  read on the clock of the country its place ends with (`09219 Miranda de Ebro ES`), and one that
  names none on Germany's.
- Kaz Post's leg (carrier key 11011) shows Kazpost's wall clocks and labels them `+06:00`, the
  offset Almaty kept until Kazakhstan moved to `+05:00` in March 2024, so its rows came an hour
  before Kazpost's own. They are dated as [Kazpost's adapter](../../carriers/kazpost/README.md)
  dates its scans.
- 17FEIA's leg (carrier key 190164) shows 17FEIA's wall clocks under the line's `timeZone`
  label, which 17TRACK marks the carrier's own: China's `+08:00` on the truck's arrivals in
  Kazakhstan, Russia and Belarus. That label is no offset of the scan, as
  [17FEIA's adapter](../../carriers/17feia/README.md) reads it. Its rows are dated as that
  adapter's answer is: the warehouse's steps on Beijing time, the truck's arrivals and a relayed
  scan on their country's clock, and the other rows on their neighbours' clocks. A row nothing
  dates keeps its wall clock in `local_time`.
- Mexico Post's leg (carrier key 13141) reads the digits Correos de México's tracker shows as
  UTC: `time_utc` keeps them, and `time_raw` and `time_iso` show them six hours earlier under
  `-06:00`, the tracker's own rows six hours later. A row is read from `time_utc`'s digits as the
  [Correos de México adapter](../../carriers/correos-de-mexico/README.md) reads its tracker: an
  office on central time on Mexico City's clock, 4-72's offices on Colombia's, any other keeping
  them in `local_time`.
- Correios Brazil's leg (carrier key 2151) places the sending post's posting and its office of
  exchange in that post's country, as `CN`, and labels that post's wall clock with Brasília's
  `-03:00`: so read, the posting came eleven hours after China Post's own acceptance. A row placed
  in a country abroad is read on that country's clock, as the
  [Correios adapter](../../carriers/correios-br/README.md) reads those rows, and keeps its wall
  clock in a country of several. Correios's own rows keep 17TRACK's reading.
- PostNL's legs (carrier keys 14041 and 14044) label PostNL's digits with Amsterdam's offset.
  PostNL keeps its customs stamps, and its label record without a place, on UTC, as Ship24 and
  Postal Ninja read their copies ([clock.ts](../../carriers/spring-gds/clock.ts)):
  read on Amsterdam's clock, a customs clearance came an hour before PostNL's own row. Those rows
  are read on UTC. Its copies of the destination post's scans, from the arrival in the country
  to the delivery, show that post's wall clock and are read on the destination's clock, as
  PostNL's adapter reads them, Moscow's for Russia: read on Amsterdam's, Russian Post's arrival
  came two hours late. A destination on several clocks keeps 17TRACK's reading.
- Aramex's leg (carrier key 100006) shows the digits Aramex's portal shows at the scan's place,
  and 17TRACK labels them all with the Emirates' `+04:00`: so read, a collection in South Africa
  came two hours before its local time. A row placed in a country on one clock is read on that
  clock, as the [Aramex adapter](../../carriers/aramex/README.md) keeps the portal's local times;
  any other keeps 17TRACK's reading.
- DHL Paket's leg (carrier key 7041) shows DHL's digits under Germany's offset and places DHL's
  rows by their country. A scan DHL places in another country shows that country's wall clock
  under Germany's offset, so read on Berlin's clock it came an hour early in a country an hour
  behind. A row placed by a country other than Germany, labelled with Germany's offset at its
  date or with the one 17TRACK puts on it on the day it looks, is read on that country's clock,
  as the [DHL adapter](../../carriers/dhl/README.md) reads it, or keeps its wall clock in a
  country of several. The recipient's order for the delivery, which names the address's country
  but which DHL logs in Germany, keeps 17TRACK's reading.
- Lightning Monkey's leg (carrier key 190744, SDH) dates the platform's rows on Beijing's clock
  under `+08:00`, those at an American airport too, and relays the delivering carrier's label at
  its town ("Example City, NJ 7001") on that town's clock: so read, SpeedX's label came thirteen
  hours before SpeedX's own. A row placed at an American town with its state is read on the
  state's clock.
- Rongding's leg (carrier key 191621, RUNDING) relays USPS's scans, placed with the country
  after them (`EXAMPLE CITY CA DISTRIBUTION CENTER,US`), at USPS's wall clocks under the line's
  `+08:00`: so read, an arrival at a Denver facility came fifteen hours before USPS's own row. Such
  a row is read as USPS's leg is, on its state's clock or that of the town the gazetteer finds.
  The line's own rows, placed `US` alone, keep 17TRACK's reading.
- Asendia USA (carrier key 100016) relays A1's tracking, which dates every scan in UTC,
  partners' scans too, and 17TRACK labels those digits with US Eastern time. A Swiss Post
  scan at 18:20 `+02:00` is A1's 16:20, which 17TRACK showed as 16:20 `-04:00` (checked
  2026-10-10). That leg's `time_raw` is read as UTC, as is Straightship's (carrier key 100262),
  whose page states its digits in UTC.
- Shiprocket's leg (carrier key 100662) shows its rows' wall clocks, India's for the hubs in
  India, and 17TRACK labels them with US Eastern time, nine and a half hours late against
  Shiprocket's own page. A row placed in an Indian state is read on India's clock, as the
  [Shiprocket adapter](../../carriers/shiprocket/README.md) reads it; any other keeps its wall
  clock in `local_time`.
- J&T Express's leg for Saudi Arabia (carrier key 100402) shows J&T's scans on Beijing's clock
  and labels the digits `+03:00`, five hours after J&T's own rows of them: J&T's tracker gives
  each scan in the zone the request names
  ([J&T Express Middle East](../../carriers/j-and-t-middle-east/README.md)). A row under that
  label is read on Beijing's clock and dated on Riyadh's; any other keeps 17TRACK's reading.
- Huiyi Logistics' leg (carrier key 192109) keeps the `+00:00` of the line's rows, whose
  digits are wall clocks ([Huiyi Logistics](../../carriers/hywl/README.md)). Read as labeled,
  most of its rows in China fall between midnight and 06:00 there, and on Beijing's clock all
  in the day. A row placed in China or Hong Kong is read on Beijing's clock; any other keeps
  its wall clock in `local_time`, as the line's own rows keep it.
- Juxi Express's leg (carrier key 190384, `SHJX`) relays the scans of the carrier that delivers
  abroad at each facility's wall clock, and 17TRACK labels them `+08:00`: so read, a copy of
  USPS's departure from a Chicago distribution center came ten hours before USPS's own
  acceptance there. A row placed abroad is read on the clock of the town, state or province its
  place names, or of its country where that keeps one, and keeps its wall clock in a country of
  several. A delivery with no place is the delivering carrier's, on the destination's clock: on
  Beijing's, Swiss Post's came seven hours before its arrival at the delivery point. Juxi's own
  rows, in China, with no place or giving a flight's schedule, keep 17TRACK's reading. Some histories also relay the
  delivering carrier's own feed, whose rows lack the Chinese copy Juxi writes after the rows it
  keys in and place themselves by a town, a state's code and a ZIP code. Those rows come at their
  instant under the `+08:00`: one parcel carried both copies of a scan, which meet to the second
  on Beijing's clock. They keep that instant, shown on their place's clock.
- HuaHan Logistics' leg (carrier key 190003) relays the delivering carrier's scans abroad the
  same way, under the same `+08:00`: so read, an American courier's scans came half a day
  before the line's own rows of them. A row placed abroad is read on its place's clock, or keeps
  its wall clock in a country of several; HuaHan's own rows keep 17TRACK's reading, its arrival
  at the destination airport too, which HuaHan writes on Beijing's clock, and a row abroad that its
  place's clock would date after the read, as the start of a clearance in Hungary, six hours ahead. USPS's
  own rows come on Beijing's clock instead, which their digits put thirteen hours late: a sentence
  row ("… on December 4, 2026 at 11:48 am", "at 3:08 pm on December 5, 2026") takes the clock its
  wording states, and in a history relaying USPS's feed its other labels ("Departed USPS Facility",
  "Arrived at Post Office", "Out for Delivery") keep 17TRACK's instant, as their sentence twins show.
  CTT Express's notice of the parcel coming, relayed without a place, keeps Madrid's clock, as
  HuaHan's adapter reads it. So do the delivering carrier's rows after the hand-off ("Has been
  given to local carrier") that name no place: they are on the destination's clock where it keeps
  one, as HuaHan's adapter and Ship24 read them, except in Landmark Global's relay.
- FIRST LINE's group's leg (carrier key 191047, `1ST`) dates the line's rows in China and Hong
  Kong on Beijing's clock, to the second, and relays the destination's rows at their wall
  clocks under the same `+08:00`: so read, an arrival at a Paris airport came seven hours
  early, before the customs scans that follow it. A row placed outside China and Hong Kong
  keeps its wall clock in `local_time`, as the
  [FIRST LINE adapter](../../carriers/first-line/README.md) keeps it. A remark in Chinese at a
  country's code, "US", keeps 17TRACK's reading: [3PE Express](../../carriers/3pe-express/README.md)'s
  agents type it in China.
- OCK (carrier key 191596), whose tracker runs FIRST LINE's software, gets Beijing's clock on its
  rows in China and the destination's wall clocks as UTC, which put a departure from Korea after
  the landing in the United States that followed it. Its rows are read as FIRST LINE's, as the
  [OCK adapter](../../carriers/ock-cn/README.md) keeps them.
- CNE (carrier key 190208) gets the same `+08:00` on every row, the import airport's included,
  which put Amsterdam's scans seven hours early. A row at an airport outside China keeps its wall
  clock in `local_time`, as the [CNE adapter](../../carriers/cne/README.md) keeps it.
- Suhu supply chain (carrier key 191030) gets the same `+08:00` on every row, its `AMS` scans
  included. A row placed outside China keeps its wall clock in `local_time`, as the
  [Suhu adapter](../../carriers/suhu/README.md) keeps it; a row in China keeps 17TRACK's reading.
  A row without a place takes the clock Suhu's own answer is dated on: from the flight's landing
  on, the destination's, where `+08:00` had Poste Italiane's first scan seven hours early.
- Shouwu International (carrier key 190436, `SWE`) gets the same `+08:00` on every row, since its
  back office reads each scan's wall clock on Beijing time. A row placed abroad keeps its wall
  clock in `local_time`, as the [Shouwu adapter](../../carriers/shouwu/README.md) keeps it, but
  iMile's rows and the notes written in China, whose `+08:00` is right.
- DAI Post's leg (carrier key 100790) shows the tracker's clocks, each the scan's local time,
  and 17TRACK puts one offset on all of them: `+01:00` on a parcel from London, on its
  Singapore and Brisbane scans too. A scan is read as the
  [DAI Post adapter](../../carriers/dai-post/README.md) reads it, in its country's zone where
  that keeps one clock. A scan in Australia or the US, or the label data, is counted in
  `undated_event_count`, and when it is the reply's latest scan the reply is inconclusive.
- CTT's leg (carrier key 16101) shows CTT's wall clocks with Portugal's offset. A row is read
  on the clock its place names, as the [CTT adapter](../../carriers/ctt/README.md) reads it: a
  CTT Express arrival in Spain and the blank-place acceptance up to a minute earlier share the site's clock.
- Quick Rabbit's leg (carrier key 101309) shows the clocks Quick Rabbit's page shows, and
  17TRACK labels them `-04:00`. Its rows are read on Madrid's clock, as the
  [Quick Rabbit adapter](../../carriers/quick-rabbit/README.md) reads them.
- Venipak's leg (carrier key 100218) shows the Baltic wall clocks of
  [Venipak's](../../carriers/venipak/README.md) page, and 17TRACK labels them `+01:00` in winter.
  Its rows are read on Vilnius's clock.
- NZ Post's leg (carrier key 14061) shows NZ Post's wall clocks, and 17TRACK labels them
  with New Zealand's offset on the day it looks: in October it put `+13:00` on August
  scans, when New Zealand kept `+12:00` (checked 2026-10-10). That leg's `time_raw` is read
  on Auckland's clock at the scan's own date. On an item NZ Post sends abroad (an S10
  number ending `NZ`), a scan after the international departure, but an airline's, shows
  the clock where it happened ([NZ Post](../../carriers/nz-post/README.md)). The leg seldom
  names a place, so such a scan borrows a country, a guess: the one its own location names,
  else that of the nearest earlier scan after the departure that names one (an airline's
  included), else the nearest later one's, else the destination the reply names: the
  recipient's country, or the country of the one other post whose leg it carries (China
  Post's `CN`). The guess can be a transit hub's country, but Hong Kong, Singapore and China
  all keep `+08:00`. When that country has several clocks, the scan stays a wall time
  (`local_time`). When nothing names a country, NZ Post's Auckland reading stays, the last
  guess: hours off, but a delivery keeps its instant. The reply stays conclusive.
- Poland Post's leg (carrier key 16081) shows Poczta Polska's wall clocks, and 17TRACK labels
  them with Poland's offset on the day it looks: after October's change it put `+01:00` on
  July scans, when Poland kept `+02:00`. That leg's `time_raw` is read on Warsaw's clock at
  the scan's own date. A scan after the departure from Poland is a partner post's, on its own
  clock: it is read in the recipient country's zone when the reply names one on a single
  clock, as [Poczta Polska](../../carriers/poczta-polska/README.md)'s adapter reads it, and
  otherwise keeps 17TRACK's reading. On an item another country's post numbered, the scans
  without a place before the arrival in Poland are that post's, and are read on its clock.
- FedEx International Connect's leg (carrier key 100222) shows FIC's own scans at its British
  hubs and, from `RECEIVED BY PARTNER CARRIER` on, the scans of the carrier that delivers in the
  recipient's country, without a place and on that carrier's clock. 17TRACK labels them all with
  London's offset, so a Dutch post's scans came an hour after the post's own times. A row from the
  handover on that is not placed in Britain is read in the recipient country's zone when 17TRACK
  names a country on one clock, and otherwise keeps 17TRACK's reading.
- China Post's leg mirrors the origin post's outward exchange scans (`到达境外出口互换局`,
  `离开境外出口互换局`) on that post's wall clock, and 17TRACK labels them `+08:00`: an NZ
  Post arrival at 06:09 Auckland time showed four hours late (checked 2026-10-10). On an
  S10 number from a country on one clock, or from New Zealand (Auckland's), they are read on
  that clock. Elsewhere, and for its handover scans (`已送交承运商`), whose clock is unknown,
  17TRACK's reading stays.
- It also copies the destination post's own scans on that post's wall clock, as China Post's
  adapter reads them (the arrival in the country and at its processing centre, import customs,
  the delivery office's scans), under the same `+08:00`: Correos's arrival at its exchange office showed
  seven hours before Correos's own row of it. When the recipient's country is on one clock
  they are read on it, and in Russia, whose copies name no office, on Moscow's, the clock most
  of Russia keeps and that of Russian Post's own rows. A landing in Australia or
  New Zealand is on that country's clock too, by China Post's adapter's rule. Bound for another country of several clocks but the US, they
  keep their wall clock: read on China's, Correios's hold at customs in Curitiba came eleven
  hours before Correios's own row of it. The US's keep 17TRACK's reading. The
  delivery office's scans count when their 【】 names a country, in its short name too
  (阿联酋); the attempt, the hold at the delivery office (`境外投递点留存`), a transit office and a
  pickup point name none and count once a scan of that post comes before them, until a scan at a Chinese office has the
  item home again. La Poste's arrival at its delivery site matched that hold to the minute.
  A copy whose location names the destination post's office in that post's own script, such as
  Russian Post's `Москва 44`, is read on that town's clock, whatever the recipient's country:
  on China's, a Moscow row at midnight showed on the evening before. A place in Chinese, abroad
  or not, and a town in China, Hong Kong, Macao or Taiwan stay China Post's own. A place in Latin
  letters alone keeps China's offset: USPS's rows China Post relays come on Beijing's clock, and
  on the facility's they fell hours after the lookup that returned them.
- Japan Post's leg (carrier key 10021) relays the origin post's acceptance, export customs and
  outward exchange scans on that post's wall clock, as Japan Post's tracker shows them, and
  17TRACK labels them `+09:00`: China Post's posting came an hour before China Post's own leg
  puts it. An outward scan uses its stated place's clock. When the place is unresolved,
  a foreign S10 issuer on a single clock supplies the zone. A row placed by its country alone,
  such as the destination post's delivery scans on an item Japan sends, is read on that
  country's clock as Japan Post's adapter reads it, or keeps its wall clock where that
  adapter keeps it: China Post's delivery office came at its Beijing digits under `+09:00`.
  A row 17TRACK places by an office abroad alone, without its country, is read on that office's
  clock: Hong Kong's air mail centre came an hour early under `+09:00`.
- ePOST's leg for Korea Post (carrier key 11051), Pakistan Post's (16011), Saudi Post's
  (19071) and Norway Post's (14081) relay the origin post's scans the same way under `+09:00`,
  `+05:00`, `+03:00` and `+01:00`, each repeating China Post's own Beijing minute, whether 17TRACK
  adds the offset or gives it as the carrier's (Norway Post's can come either way). A copy worded
  as the origin's (Korea Post's posting and outward exchange scans, Pakistan Post's "… in origin
  country", Norway Post's collection, export terminal, export clearance and departure from the
  origin country) or placed in the origin country is read on that country's clock, as Japan
  Post's are. Hongkong Post's leg (8011) relays Japan Post's scans under `+08:00`, placed
  `JAPAN`, and is read the same way. Correo Argentino's leg (1121) relays the origin post's scans
  under `+00:00`, marked `(Otb)` or `(EDI-received)`, and is read the same way. On an item Argentina sends, the rows so marked are
  Correo Argentino's own, placed in the destination country at the digits UPU's record gives for
  Argentine offices, and are read on Argentina's clock. Its rows marked `(Inb)` on such an item
  are the destination post's scans at that post's wall clocks under the same `+00:00`: they take
  the clock of the country they are placed in, or the recipient's, and keep their wall clock alone
  in a country of several, as Australia. On an item from abroad, its rows marked `(Inb)` are its
  own scans, which are on UTC as labeled, and so are China Post's copies of them under `+08:00`
  (`carriers/correo-argentino/clock.ts`).
- Correos de El Salvador's leg (carrier key 19031) dates its own scans in UTC, as its own
  tracker does, and its copies of the origin post's scans, marked `(salida)` or
  `(recibido por EDI)`, at the origin office's wall clock; 17TRACK labels them all `-05:00`
  (checked 2026-10-11). Its own scans are read as UTC, its copies on the clock of the
  country an S10 number ends with. From a country with several clocks, 17TRACK's reading
  stays, the last guess.
- Correos Spain's leg (carrier key 19181) shows Correos's wall clocks, worded "PHASE,
  summary, details", with Madrid's offset. Its copies of an origin post's scans, told by
  Correos's summaries "En oficina de cambio" and "En aduana de origen", or by the release's
  details, which name the export at origin, are at that post's clock, as on Correos's own tracker ([Correos](../../carriers/correos-spain/README.md)):
  they are read on the clock of the country an S10 number ends with, or stay wall times
  when it has several.
- Swiss Post's leg (carrier key 19251) relays the destination post's arrival, customs,
  sorting and delivery scans, with no location, at that office's clock under Swiss Post's
  offset ([Swiss Post](../../carriers/swiss-post/README.md)). They are read on the clock of
  the recipient's country (`shipping_info`) when it keeps one; else 17TRACK's reading stays.
- La Poste's leg (carrier key 6051) shows La Poste's feed with its offsets. A partner
  post's scan abroad carries that office's wall clock, as La Poste's own feed does
  ([La Poste](../../carriers/la-poste/README.md)): under Paris's offset on a Colissimo parcel
  (an S10 number of the C series), read as UTC and shown on Paris's clock on a tracked letter
  (the L series). It is read in the country's zone, or stays a wall time where the country has
  several. Other numbers' partner scans keep 17TRACK's reading.
- India Post dates a take-off, a landing and a bag's unloading with an airport's wall clock
  labelled UTC, and 17TRACK keeps the label: a Mumbai take-off showed 5.5 hours late, a
  Frankfurt one 2 hours late, an unloading at Paris an hour late. A landing's and an
  unloading's airport is the flight route's end, which 17TRACK leaves out. India Post rows
  worded `Aircraft Departure`, `UPLIFT`, `Aircraft arrival in Transit country` or `Bag
  unloaded at destination Airport` are counted in `undated_event_count` instead of dated.
  The scans before one still describe the parcel, so the reply stays conclusive. India
  Post's own adapter places them.
- India Post's rows from the destination's post have that office's wall clock under India's
  offset: Sydney's office of exchange came five and a half hours late against India Post's own
  row and Australia Post's scan. As India Post's adapter reads them, they run from the first row
  marked `(Inb)`, including the delivery office's unmarked arrival and delivery, to an outbound
  mark `(Otb)`, take-offs aside. They take the recipient country's clock when it keeps one, else
  stay wall times for their place to date.
- DHL eCommerce US's leg (carrier key 7047) adds an `EN ROUTE` row without a place each time
  17TRACK asks Webtrack again, stamped with that moment. It echoes the status, so it is left
  out, as [DHL eCommerce's adapter](../../carriers/dhl-ecommerce/README.md) leaves it out.
- Original scan text is kept: the English interface does not translate descriptions. Quotes and
  ampersands that a row brings escaped for HTML (`J&amp;T`) are read back. China
  Post's leg, and JHGJ's and Xuchuan's (XC), which relay China Post's labels, show a label in the English the
  [China Post adapter](../../carriers/china-post/README.md) shows, its places left to the location,
  and a copy stored in Chinese takes the English in place. A label that names its place only in 【】
  ("启运【Example】") with no location gives it that place; a partner's scan abroad gives its
  country's code there before its English cut short ("【ZZ Arriyal at Processin】"), and that
  code is its place. Pengyou's leg writes its place in
  brackets after its English wording ("Airline received【Example】"); with no location, that place
  becomes the location, and a copy stored with the brackets takes the new form in place. JD
  Logistics' and YTO's scans come without a location, their site in the Chinese sentence
  ("您的快件已到达【示例分拣中心】"): it is read as those adapters read it, and the sentence stays whole. XDP's
  scans come as their type and description ("CREATE, --"); they keep the description, or the type
  where XDP gives "--". Chronopost's scans come with the office and the label as the location
  ("EXAMPLE CEDEX, Shipment in transit") and both, then the scan's extra fields, as the
  description, or with no location and the office ahead of the label; they keep the label at the
  office, as Chronopost's own result does, and a copy stored in 17TRACK's form takes the new one
  in place. Quick Fort's rows come as the tracker's whole sentence, with the place in it and, on a
  delivery, the recipient's street; they are read as Quick Fort's own result reads them, so the
  street is dropped.
- Each scan keeps the `location` 17TRACK reports, unless it
  is Posti's "ULKOMAILLA" ("abroad") or the "目的国" ("destination country") China Post's feed
  gives an airline's arrival in place of a country's code: neither names a place. China
  Post's feed can also give the scan's status there, at times with the place after it in 【】
  ("Departure from【Example】") or before its airport ("Arrival at Example Airport"); the scan
  keeps only that place, without a full Canadian or British postcode, or none. A town loses the
  eight-digit code of the China Post office that follows it, and a copy stored with the code
  takes the new form in place. JCEX's places come with the row's offset after them: a US town
  as "TOWN;ST;POSTCODE;-07:00", kept as the town and state, or the destination JCEX files the
  row under, "US+08:00", which names no place under an offset the country never keeps (JCEX's
  rows in China). A US town can also come as "TOWN,ST,US,POSTCODE", kept without the postcode.
  JCEX's "The carrier" names none either.
- The carrier's delivery estimate, `time_metrics.estimated_delivery_date` with source
  `Official`, becomes `expected_delivery`, and its `from` `expected_delivery_from` when it
  names an earlier day. Only the days are kept, since 17TRACK can put its own offset on a
  carrier's clock. 17TRACK's own forecast (source `17TRACK`) is not kept, nor any estimate
  once the parcel is delivered or returned.
- The last mile's number 17TRACK lists for the parcel, `misc_info.local_number`, becomes
  `delivery_tracking_number`, with as `delivery_carrier` the carrier 17TRACK names when that
  carrier's own rule claims the number. The site's reply can name none (`local_provider` null,
  `local_key` 0): the number then names the one carrier whose high-confidence rule alone claims
  it, as a Poste Italiane 5P code does, unless the recipient's country 17TRACK states is not among
  that carrier's. The number asked, or one no carrier claims so, is left out.
- The recipient's country (`shipping_info.recipient_address.country`) is `destination_country`. Where
  17TRACK names none, the country a forwarder's scan of the arrival in the destination country, or at
  its regional facility there, is placed in stands for it. The arrival at an airport does only in the
  United States: one in the Netherlands is the gateway of parcels for all of Europe.
- The parcel's weight (`misc_info.weight_kg`) and its service (`service_type`) are told where the
  carrier's page gave them. `weight_raw` alone has no unit.
- At most 20 carrier legs and 1000 events. Per-event `address` is never read, and of
  `shipping_info` only the countries: the address can be the recipient's street.

## Rejected approaches

- Unsigned direct POST: returns HTTP 200 with rejection code `-14` (current endpoint) or
  `-10` (legacy endpoint). Embed-style widget requests get `-14` too.
- The 2019 anonymous endpoint (`kamushadenes/tracker17`): superseded.
- Account-based clients (`mderazon/seventeen-track-js`): need sign-in.
- API-key integrations (official API, `TA2k/ioBroker.parcel`): need a provisioned key.
- A separate widget integration: ChinaPostalTracking's tracker is 17TRACK's public widget
  on the same `track/restapi` endpoint. The normal page route already works.
- Making 17TRACK first for everything: a browser lookup costs seconds, while Ship24's
  direct HTTP usually answers in under a second.

## Testing

No dedicated live test. `npm run test:carriers:live -- testing/expandedCarriers.live.test.ts`
with `FLARESOLVERR_URL` set runs the whole chain, which can end at 17TRACK. Unit tests use
synthetic [fixtures](fixtures/README.md).
