# JCEX

JCEX (佳成国际物流有限公司, Hangzhou Jiacheng International Logistics) sends parcels from China
and hands them to a delivering partner in the destination, such as USPS in the United States.
Tracked through the lookup its tracking page makes.

## How it works

1. `origin`: one `POST https://track.jcex.com/api/track/tracking` with
   `{"numberList":["<number>"]}`, as the tracking page's script sends it, to JCEX's origin using a
   request-scoped DNS override. The URL, HTTP host, TLS server name and certificate verification
   remain those of `track.jcex.com`. This uses the supplied Node fetch transport's Undici
   dispatcher support; no global resolver or TLS setting changes. It starts every lookup because
   JCEX's CDN can stay unreachable for days while the origin answers. The request needs no
   cookie, token, key, account or browser. The JSON reply holds one entry per number with JCEX's
   waybill and order numbers, the shipment's status and its rows newest first, each in English
   and Chinese with a place, a country and an offset.
2. `direct`: the same request through JCEX's CDN, when the origin fails to connect, redirects,
   lacks the route or cannot be pinned in this runtime.
3. `retry`: one more connection attempt if the CDN also fails to connect: at the origin when it
   failed to connect too, otherwise at the CDN.

- The shipment counts only when its waybill or order number is the one asked.
- An unknown number comes back without a shipment, or with neither number and the status
  `NotFound`. A waybill JCEX has printed but not scanned comes back with its numbers, the same status and no rows: it has
  no history yet. Any other refusal is inconclusive.
- Redirects are not followed, and a bot check in place of the reply is a challenge.
- Some wordings and places come with quotes and ampersands escaped for HTML ("scanned &amp;
  bagged"), which the adapter reads back.

## Notes

- JCEX files every row under one of 17TRACK's sub-statuses (`platformEventCode`), and the map
  reads that code: JCEX's own event codes group rows of several stages. The origin warehouse's
  "Arrive at the delivery point" is the parcel reaching JCEX, which the shared rules would read
  as a parcel waiting for collection. Rows without a code are read by their wording.
- JCEX files its handover to the delivering partner's depot as delivered too, so
  `Delivered_Other` counts only with wording the shared rules read as a delivery, and the
  handover rows seen are transit. So are the delivering partner's collection and its receipt at
  each transit point, which it files as a pick-up although JCEX took the parcel in long before. A
  pick-up on the first scan, before anything moved the parcel, is its receipt in China and reads as
  the acceptance; any receipt read as an acceptance after the first scan that moved the parcel is
  a hub's, in transit. Rows seen under a code too broad for them, such as
  Colissimo's failed visit under `Exception_Other`, are mapped one by one. So is the courier who
  holds the parcel and has yet to set a time: in transit, although JCEX files the row as out for
  delivery. The ship's schedule ("SCHEDULE DEPARTURE TIME", "SCHEDULE ARRIVAL TIME") is a plan and
  has no stage. Neither has the row that names the ship, its container and the day it is expected at
  the port ("船名航次：… 预计…到港").
- Rows come newest first, but JCEX puts its own milestone, such as that handover, on top. The
  rows are ordered by their clocks, and rows at one time keep the reply's order.
- JCEX writes its own rows on Beijing's clock, under China's offset or the destination's. It
  lists a scan it relays from Yanwen or the delivering partner twice: as the source's row under
  the source's offset, and as its own copy, the same instant on Beijing's clock under the same
  code. A copy without a place can be to the minute of a scan listed to the second, under the
  scan's code or, with no code, in the words after the partner's short status ("Delivered, …").
  The copy is dropped, and the source's offset holds for every row under it, wherever its
  place. A scan relayed on Beijing's clock comes twice too, once in JCEX's own words under the
  bare place `CN`, sometimes under another code; that row is dropped and the source's words
  stay. The order data, filed under neither a country nor a place, is on Beijing's clock
  whatever offset it carries, but a row that has no code either and states the offset the
  destination keeps then is the delivering post's, as Česká pošta's and Colis Privé's, on that clock. DHL Paket's
  notice of the sender's data comes there too, under China's offset with DHL's digits, so it is read on Germany's
  clock, as in the other lines that relay it. JCEX's notice, listed twice at one second in two wordings, is kept
  once, in the first. A delivering partner's scan can also come in its short words and
  again with its sentence after " -> ", at one clock and place, each under the code JCEX gives
  its words: the fuller row stays. It lists the partner's scan again to the minute too, at the
  place with or without its postcode or country: the row to the second stays. A scan listed at a town
  and again at the country alone, at one clock in the same words, stays at the town. JCEX can also
  list a scan again with places before its words ("【SHEN ZHEN】, 深圳市, …"), several times over and
  under another place: such a row is dropped when the same words stand at its clock without them.
- Other rows are read on the clock their place keeps: its country's when the country has one,
  and in the United States its state's when the place names one, as USPS writes it or as JCEX
  writes the delivering partner's scans: the state and the country alone ("ST, US"), or the town,
  state and postcode with the offset of the place's clock after them ("TOWN;ST;POSTCODE;-05:00").
  JCEX lists such a scan again to the minute in the second form, at times with the mark ";WC;" after
  its words, which is left out. The offset written there dates the scan where the state keeps it then,
  on its main clock or another of its own (East Tennessee's Eastern time), whatever offset the row
  carries, so a partner's label created after JCEX's receipt in China is not read on China's clock.
  That place reads as its town, its state, its postcode and the US ("TOWN, ST, POSTCODE, US"),
  without the offset: a state alone such as
  `IL` would name a country, so a row filed under the United States at one is shown as `IL, US`
  too. A postcode in any other place is a part of it too ("TOWN, ST,
  POSTCODE"). A row whose place is a bare country code keeps that country's
  clock: JCEX files its Hong Kong hub's rows under the destination with the destination's
  offset. An offset the place does not keep at that time, and a place without one clock, keep
  the wall clock: Colissimo's rows come on France's clock with China's offset. Full-width commas in a
  place ("TOWN，ST，POSTCODE") read as commas.
- JCEX writes China's offset over most rows it files under the United States, but their digits are
  the clock of the place: USPS's sentences state the same time at the facility, and JCEX lists
  its flight, customs and warehouse steps just after that clock passes them. These rows keep their wall clock. A row
  at the country alone, or at a town whose state has several clocks, is ordered on the clock of
  the reply's last US place before it, else of the first one after it, else on Eastern time: an
  import clearance after a landing in California comes after the landing.
- Two kinds of US rows under China's offset are on Beijing's clock, since JCEX lists them hours
  before the clock of their place comes to them:
  - every row at a state or a town, when the reply holds a partner that writes its places state
    first ("ST,TOWN,POSTCODE");
  - the landing and the release as two lines word them ("Flight arrival", "Shipment arrived at
    airport", "Customs clearance has been completed", "Custom clearance completed"), with the
    customs steps at the same place.
- JCEX writes its own Shanghai office (`SH, CN`) on rows of parcels that never pass there: such a row
  is shown at the town its words begin with ("深圳市 , 邮件离开…"), else at China. "Departure station"
  and "Port of destination" name no place and are left out.
- A US delivering partner can write all its rows on one clock, which JCEX gives every one of
  them, from Nevada to New Jersey. When some of those places keep that offset, the reply lists
  the rows newest first on it, and their places' own clocks would put a row after one listed
  above it (a departure from Nevada after the arrival in New Jersey), every row of the partner's
  under that offset is read on it, a town without its state too. The partner's label, under the
  order data's code, comes on its state's clock with China's offset and keeps its wall clock.
- On a parcel to the United States, JCEX can file a US partner's scan under its state's code
  read as a country ("TOWN,IN", Indiana, under India with India's offset, or "CA,TOWN,POSTCODE",
  California, under Canada), or under China at a place its other rows file under the US. Such a
  row is read in the US, as the rows filed there are.
- The newest scan's instant, when it has one, is the last update, and a delivered scan's is the
  delivery time. Rows dated after the read are dropped.
- Seconds after it takes a parcel in, JCEX writes a timeline up to the delivering partner: rows
  on one second of the minute, each a whole number of six minutes after the one before. Three
  or more such rows in a row are no scans and are dropped too. So are three or more starting
  within a minute after the receipt, whatever scans fall between them: such a timeline can put
  the parcel through the destination's customs while the warehouse in China is still handling
  it. Their clocks are named in `written_ahead`, or, for an order with nothing else, in its
  error, so that a provider's copies of them are set aside as well, and the rows are kept as
  planned steps.
- Other rows it writes are held the same way ([`written.ts`](written.ts)), on proof only, as people
  also enter real rows to the minute:
  - After "邮件离开处理中心【深圳市】", a post office, the flight, the landing and the import
    clearance follow at the same minutes for every parcel. Two or more of these steps, each in its
    words and at its exact distance from that departure, are held.
  - Some histories follow the route template of [XYL-Ships](../xyl-ships/README.md). The wordings
    that only the template has are held whatever their clocks, with its last two steps beside them.
    Its first steps are also real parcels' wordings and stay, and so does a delivery at its end.
  - A second sequence runs from "Processing at Facility" to "Parcel currently being arrived" and
    "Delivered". Its words alone prove nothing. It is held when the delivery comes a whole number of
    hours after the arrival, to the second, or when its steps follow one another every hour and a
    half: the first holds the delivery too, the second leaves it.
  - Six or more rows in a row, each a whole number of 4 hours 48 minutes after the one before, are
    held whatever their words.
- The recipient's city, province and postcode are the result's `receiver_address`. A partner's
  field after a delivery's wording, "-track_signperson:", is left out of it and names who signed,
  unless it only says "OK". Where the partner left the parcel ("Delivered, Door/Yard.") is the note of the delivery, and
  the hours USPS promises as it sends a parcel out are the estimate. The shipment's reference and the days its line
  usually takes are not read.
- Common scans JCEX words in Chinese, such as the collection, the export and import releases and
  the flight's departure, carry scan templates, so readers outside China get them in their language.
  A row in Chinese and in English is shown in English, in its own words or, where those say something
  else than the Chinese ("Customs held（清关中）"), in the `english` of its entry in `statuses.json`.

## Limitations

- No service, sender, recipient's name or proof of delivery, and no estimate but the hours USPS promises on its round.
- The delivering partner and its number are not named: the reply leaves them empty.
- A copy listed without the scan it copies keeps the offset it carries, which can be the
  destination's on Beijing's wall clock. The app's scan-identity policy lets that scan take the
  copy's row over once JCEX lists it. It also reads a partner's place stored as JCEX writes it,
  `TOWN;ST;;-05:00`, as the same place as `TOWN, ST, US`.
- A written sequence whose clocks prove nothing reads as scans, its delivery included. One that its
  delivery proves reads as scans until JCEX lists the delivery.
- Other JCEX number layouts are not looked up until one is seen.
- The origin address can change; the CDN answers then, when it connects. A custom fetch
  transport must support the request's `dispatcher` option to reach the origin; one that ignores
  it reaches the CDN at every step. Definite replies, rate limits and browser checks are not
  asked again at the CDN.

## Numbers

ParcelPanel's JCEX page offers waybills of `JCZ`, ten digits and `DH`, and JCEX's tracker
answers them. Waybills of `JCZ`, ten digits and `IN`, sent by sea to the United States, are JCEX's
too: its tracker names such a number as the shipment's waybill and order number. `jcex-1` claims both layouts. Its
waybills of `JCE`, two letters, ten digits and `YQ`, the layout several Chinese forwarders share
under their own three letters, are its own as well, named the same way, and so are those of `JCB`,
ten digits and `YQ`; `jcex-yq` claims both.

JCEX's tracker names a waybill of `JCY`, ten digits and `DH` as its own as well, but
[Huayutong's](../huayutong/README.md) tracker answers another that JCEX's does not know. `jcex-jcy` is a low
suggestion beside Huayutong's, and recognition asks both.

Waybills of `JC`, ten digits and `JD`, sent by sea through China Post, are JCEX's too: its tracker
names such a number as the shipment's waybill and order number. `jcex-jd` is a low suggestion that
recognition confirms there.

Readers also type a `DH` waybill without its `JCZ`, which JCEX's tracker does not find. The adapter
puts `JCZ` back and gives the waybill as the parcel's own number. Ten digits and `DH` alone are a
low suggestion (`jcex-without-prefix`) that recognition confirms on JCEX's tracker, since other
forwarders print ten digits and `DH` behind prefixes of their own.

## Testing

`JCEX_TRACKING_NUMBER=... JCEX_UNKNOWN_NUMBER=... npm run test:carriers:live -- carriers/jcex`
