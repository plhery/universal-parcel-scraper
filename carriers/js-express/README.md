# JS Express

JS Express (急速国际), run by 急创速供应链管理（苏州）有限公司, ships parcels abroad from China
for online shops, through dedicated lines, express and postal services, and a local carrier
delivers them. Tracked through the lookup its English tracking page makes. 17TRACK's carrier
list names it "JS" (the js-exp.com entry), so that name is an alias.

## How it works

1. `direct`: one `POST https://www.js-exp.com/EN/index.php?c=trace` with the form body
   `card_num={number}`, as the script of the English tracking page `EN/index.php?page=19` sends
   it, with that page as the referrer. It needs no cookie, token, captcha or browser. The reply
   is JSON, served as HTML: the waybill, the country it goes to, the destination courier's
   number once it has one, and the scans newest first.
   The tracker can take a dozen seconds to answer, so each request gets twenty seconds of the
   budget rather than half of it.
2. `retry`: a lookup that fails to reach the tracker, hangs or gets a web page in place of its
   JSON is sent once more within the budget. A challenge leaves the rest of the budget to browser recovery.
3. `trawl`: after a browser check, the optional TRAWL service opens the same guest lookup
   with `card_num` in its GET query. It reads the JSON text the browser renders and applies
   the same whole-waybill, history and clock checks. No custom browser helper is needed.

- An unknown number gets `code` 1 and "未获取到任何数据,请提供有效单号!", which is not found. A
  waybill without scans, which the page's script shows as "暂无轨迹数据", has no history. An
  empty reply is inconclusive. A 403, a Cloudflare check, a captcha prompt or the lookup's
  refusal alone in place of the answer is a challenge. A 404 or a redirect is a moved route.
  nginx's "429 Too Many Requests" page, which also comes under HTTP 200, is a rate limit. It
  often passes within seconds, the first lookup after a quiet spell included, so when the
  budget leaves time the lookup is sent up to twice more, three seconds apart. Lookups sent
  together get it far more often than lookups sent one after another, so each transport sends
  one at a time. The gateway also sends it through China's day, however seldom the lookups
  come, most around midday in China and seldom in its early morning. Its refusals come in spells
  of a few seconds to half a minute, an idle address gets them too, and the lookup after a spell
  answers. So after a third refusal the lookups through the same transport
  rest for half a minute: they send nothing and fail as our own pacing with the wait. Each refusal
  after a rest doubles the next, up to two minutes, and a reply ends the spell. A longer rest only
  turned lookups the gateway would have answered into our own pacing.
  Another web page under HTTP 200, which the lookup sends now and then, is the tracker
  failing, so the lookup is tried again, and is unavailable rather than its reply changed when
  the page comes back.
- The reply must name the whole requested number as `jsWaybillNo`. The tracker matches whole
  numbers only.
- The lookup also answers a shop's order number, letters then digits, with the waybill whose
  `orderNo` it is whole, and that waybill becomes the canonical number. Universal providers file
  such numbers under the carrier. Recognition asks about waybills and about
  [JCH](../jch/README.md)'s references, `JCHSG` and thirteen digits, which JCH books with JS
  Express on some lines; another order number's shape names no carrier. That rule is
  preferred: JCH's tracker can list the same reference with the same scans but without the
  delivering carrier, and recognition then settles on JS Express.
- Recognition stays on HTTP and opens no browser session. A rate limit, explicit missing
  parcel or changed schema does not start browser recovery.

## Notes

- The Chinese tracking page's query button posts to `index.php?c=test` and asks for an image
  captcha first. The home page's form renders the same scans without it, but not the courier's
  number or the country. The English page's lookup gives both without a captcha, so the adapter
  uses it.
- Without the tracking page as its referrer, the lookup prints the refusal "非法请求" and then
  answers anyway. The adapter sends the referrer and drops a refusal printed before an answer.
- `trackNo` is the destination courier's number and becomes the delivery tracking number; a USPS
  routing barcode gives its package identifier. The reply does not name the courier. It is the
  carrier the catalog settles the number for at high confidence, when that carrier works in the
  country the parcel goes to, and the tracker then asks that carrier's adapter. DHL Paket's
  twelve digits and JJD with sixteen are shapes other couriers use too, GLS Germany's and
  InPost's among them, so such a number names DHL only on a German parcel whose history holds
  DHL Paket's own rows. On an Austrian parcel, 312 and eight digits are GLS Austria's parcel number
  without its check digit. Elsewhere the result names no courier, and the shared hand-over may still
  ask the carrier the number names at high confidence, or the only one it fits that delivers in
  that country, to confirm it: a Colissimo number on a parcel to Belgium asks La Poste, and
  thirteen digits on one to Germany ask iMile.
- A row is a clock, a place and a wording. Clocks are wall clocks to the second, with
  no zone, and one history mixes China's with the airports' and the destination courier's. The
  reply lists them by wall clock, which can put China's row above later ones in America: rows
  that all have a known clock are then put in order by instant. Otherwise the reply's order
  stands.
- A row at a place in mainland China, named for the country, a region such as South China, a
  province or a city, or written in Chinese other than Hong Kong's, Macau's or Taiwan's, is on
  Beijing time. A flight's departure filed there keeps its wall clock:
  one has come hours after its flight could have left, given the landing that followed.
- A row at a place written in Japanese, in kana or with a kanji only Japan writes, such as a
  courier's branch ("…営業所"), is on Japan's clock, whatever offset it carries: JS Express gives
  the Japanese partners' rows China's, and on Japan's clock the customs broker's rows fall between
  JS Express's own at the airport, minutes apart.
- Micro Express's rows, copied in its words once it is the courier in Australia, are on UTC, the
  instant Micro Express's own tracker gives the same scan to the second; read on Melbourne's clock,
  they would come eleven hours early. Their place, a suburb and its state, does not change that.
- DHL Paket's rows in DHL's own words without a place, its notice of the sender's data before the
  flight among them, are on Germany's clock whatever offset they carry: read on Beijing's, the
  notice came seven hours before DHL's own of the same minute.
- In a history that names Straightship, or when the waybill gives a number of Straightship's, its
  rows are on UTC, the clock of Straightship's own page: those that name it, those whose wording
  ends with a town and a Canadian province, and its placeless "Package information is created in
  the system" and "Handed over to the last-mile carrier", which its page shows on the same wall
  clock.
  Straightship's record of the parcel's data comes within a minute of the Chinese warehouse's
  inbound scan only when the one is read on UTC and the other on Beijing time, and its
  deliveries then come before the 9 pm its round promises.
- In a history that holds one of Emile's own steps, in its capitals ("ARRIVE TRANSITHUB",
  "OUTBOUND SCANNED"), Emile's scans are on Toronto's clock, whatever depot they name or none:
  Emile's own feed states Toronto's offset for each scan, and on Vancouver's clock a round in
  Victoria came after the lookup that listed it. Its record of the waybill keeps its handling.
- USPS's scans come from three feeds. Those to the minute, with the town, state and postal code,
  are on the town's clock, as USPS's own delivery at the same minute shows. Those to the second,
  such as "Arrived at USPS Facility" at a distribution centre, are on UTC: a copy of USPS's label
  came at the instant USPS gave it read on UTC, and an arrival read on Chicago's clock would have
  come hours before it happened. In a history with those, USPS's rows that do not name it, such as
  the post office's arrival, the step between facilities ("In Transit, Arriving On Time"), the
  round, the delivery, a round that found no such address and the return it starts at a bare town,
  are on UTC too, and so are its rows on a whole minute without a state: each lands on the minute
  USPS's own tracker gives, while the town's clock would put it hours later. The third, also to
  the second, writes its places with their state: "Town,ST" without a space or postal code, "TOWN
  - ST", or any place before " - US". One such place among USPS's rows, the ones that do not name
  it included, puts all of them on their places' clocks, labels too, as USPS's own tracker gives
  the same acceptance, arrival and label to the minute; the feed on UTC names bare towns and
  facilities only.
- La Poste's arrival in France and its passage through a platform ("Arrived at destination",
  "Handled by local carrier"), to the second at one of La Poste's sites, are on UTC, though the row
  states Paris's offset: each comes at the instant La Poste gives the same scan, as in the copies
  YunExpress and 4PX relay. Transport rows to the minute and the delivery office's scans keep
  Paris's clock.
- "Cleared customs" at Kennedy, on a line to Canada, is on UTC though the row states Toronto's
  offset: read so, it comes seconds after Mississauga's row of the same release
  ([OCK's rule](../ock-cn/clock.ts)).
- A row can come without an address but with its country, its province and an offset, as JS
  Express's collection and outbound sorting do. When that country keeps one clock and the offset is
  that clock's, the row is dated at it: it would otherwise take the clock of a scan beside it, at
  the airport abroad. Its place is the town the reply names in `city` with that country, or China
  alone. The province is left out, as it can be another town's (Guangzhou for Dongguan), and so is a
  town in the destination's country, which can be the recipient's. "Domestic sorting has begun" states no
  country: it is China's, as the scans around it are.
- J&T Express Germany's delivering depots come as codes ("C.BAW000"). A row there shows the town or
  district that one of the parcel's scans names with that code, and no place when none does.
- On a parcel a private courier delivers in the US, that courier's rows are dated at the offset they
  state: GOFO's, SpeedX's and YWE's own trackers give the same scans at the same instants, at a bare town
  or no place at all. SwiftX's rows name a state, whose clock the offset must be. JS Express's own
  rows at US airports state other cities' offsets, and so do USPS's, so neither is read this way.
- A row whose whole wording is a bare number says nothing of the parcel and is left out, as is the origin hub's
  second print of the label (`REPRINT LABEL`).
- A flight listed twice at the same second, at the airport's code and at the country's name alone,
  is kept at the airport.
- Other rows' offsets are often another place's: Straightship's rows carry China's,
  Amsterdam's carry its winter offset in summer, and Gatwick's and Singapore's others. A row
  without a place, or placed at the destination's country code alone, is read on the destination's
  clock when the destination keeps one clock and the row's offset is that clock's at its wall clock,
  as the destination post's and courier's rows are, and on UTC when its offset is +00:00 and none of
  the destination's clocks ever is: the destination courier's record of the merchant's data, which
  then comes a minute after the Chinese warehouse's inbound scan, at the instant the courier's own
  tracker gives it, and at which a universal provider's copy of it lands. JS Express's steps of the
  last mile in the US, placed at "US", state `-04:00` in December too, as its rows at an airport do:
  they are on New York's clock. The country code alone is the parcel's destination, not the row's
  place, and is left out. GOFO's rows at a site's
  three-letter code, such as its regional agency in Marseille ("MSL"), are on the destination's
  clock when it keeps one: the code is GOFO's, not an airport's. Other rows at an
  airport's code or without a place keep `local_time`, as do other couriers' rows: iMile's name
  no country. CTT Express's statuses ("Pendiente de recepción en
  CTT Express", "En reparto", "Entregado") come two hours after CTT Express's instant, to the
  second, whatever Madrid's offset, as CNE relays them: they are read so, whatever offset the row
  states, an incident with its reason behind the label included. The newest row's instant, when it
  has one, is the last update, and a dated delivery's is the delivery time.
- Landmark Global's record of the parcel's data ("Shipment Data Uploaded" and "Processed", at
  Grâce-Hollogne by Liège Airport) is on Belgium's clock: it then mostly comes a minute after the
  Chinese sorting centre's inbound scan, when the line files it, and hours before the collection on
  Beijing's.
- The destination courier's "Data Received" without a place is on UTC though it states the
  destination's offset: so read, it comes a minute after the Chinese sorting centre's inbound scan,
  at the instant that courier's own tracker gives the record, and at the stated offset an hour or two
  before that scan. A copy listed whole hours later, to the second, is on the destination's clock.
- Asendia's "Label creation" at Hong Kong is on UTC too, a minute after the inbound scan. GOFO's
  "Shipping Label Created" without a place, on a parcel to the US that has no courier's number yet, is
  dated at the American offset it states, as GOFO's own rows are.
- A clock at midnight to the second stands for a day without an hour, as in the British partner's
  "PARCEL DATA RECEIVED AWAITING COLL.": the row keeps its day alone, unless its instant is known.
- JS Express adds rows of its own between real scans, marked `is_add`: "Domestic allocation has
  begun" 48 hours after the outbound sorting in China and the customs agent's queue 48 hours after a
  notice of arrival. Without a place, such a row is dated at the offset it states, China's: it then
  comes a whole number of hours after its real scan. On the destination's clock it would come seven
  hours late in Poland or Hungary in winter, and fourteen on Chicago's, after a notice at O'Hare.
- It adds the destination courier's steps too ("Local courier has received the parcel", "Being
  processed at local sorting center" and the rest), every 72 hours after the hand-over, whether that
  courier has the parcel or not: its first scan can come days later. These rows are left out unless
  the history holds nothing else.
- Its own steps at origin can come before the warehouse has sent the parcel out or after its flight,
  and the count of its cargo in the customs warehouse 72 hours after the import release: a step
  without a place that the parcel's scans contradict is left out.
- Its sea and rail line to the US writes its own notes in Chinese: the order, the warehouses in
  Shanghai and Yiwu, the loading, the export declaration, the sailing, the arrival and unloading at
  the US port, the clearance, the container's pick-up, the rail leg inland and the delivery to the
  warehouse the shipment is booked into, with the line's forecasts of a sailing, an arrival or a
  delivery, which move nothing. The notes are on Beijing's
  clock, whether they name the port of loading, the US port, the rail terminal or no place, and
  whatever offset they carry: so read, each note that names a local day falls on that day at the
  port or terminal, where the +01:00 17TRACK gives them puts most on the next day and put the rail
  leg's arrival after 17TRACK relayed it. 17TRACK files every row of the line from the warehouse on
  under the delivery round's code; its rows take JS Express's map instead, and a step the map lacks
  is in transit.
- JS Express's own rows and its partners' share the history in their partners' words. A
  destination courier's wording repeats the place with its province, as "Delivered (Sample Town,
  ON)": the adapter moves it into the location, so the wording stays the same from town to town.
  A place without a letter, such as "1", names no place and is left out, as is the tracker's
  "Array" for a partner's place it holds as a list.
  JS Express's own status in Chinese shows the English its entry in
  [statuses.json](statuses.json) gives, and takes over the row stored in Chinese. China Post's
  domestic scans show the English China Post's adapter gives them, with the Chinese, which names the
  office, as the `original_description`, and take over their rows stored in Chinese the same way.
- The tracker relays China Post's domestic scans from two feeds: one dates them to the minute
  and places them in the town, the other to the second with the office's code after the town,
  and can word an arrival differently. A scan from one takes over the row stored from the other
  less than a minute away, so the parcel does not show each scan twice when the tracker switches.
- The posts' IPS scans come after the office's country in capitals, "CHINA Send item to customs",
  and take the stage PHLPost's map gives the event. China Post's posting among them is its receipt
  of the parcel JS Express collected days before, so it is in transit. China Post's labels for the
  destination leg in Chinese take the stage its map gives them.
- The clearance agent's receipt after the import release is in transit, as at
  [4PX](../four-px/README.md).
- iMile's scans as the destination courier open with the centre's name in 【】, so each pair of
  centres makes a new wording. They take the stage iMile's own sentences give, as its adapter
  reads them. Its run that ended before it reached the parcel ("Route not completed", under `DDE`)
  tried no door, so it is in transit, and so is the parcel back at the station after it.
- J&T Express Germany's scans as the destination courier, in German, open with the district in
  【】 and name its sites in 【】. Emptied of those names, they take their entry in
  [statuses.json](statuses.json). Its first scan, when it takes the parcel from the line's hand-over,
  is in transit. Its German rows, its round, delivery and record of the order's data among them, are
  dated at the offset they state. Neither the wall clock nor that offset is Germany's, but together
  they give the instant J&T Express Germany's own tracker gives each scan, to the second, and the
  order's data then comes as JS Express's sorting centre takes the parcel in. That instant is shown on
  Berlin's clock, its sites' own; read as Berlin's wall clock, they would come two hours early.
  Its return code covers the parcel at its delivering depot too, named by a code ("[C.BAW000]"), from
  where it goes out: that is in transit, or the missed round when it follows one. At a hub it is the way back.
- J&T UK's scans, in English, name the district and sites in 【】 the same way and take their entry
  once emptied of them. Its pickup also names the courier and the network's phone, which its entry
  reads as ellipses: it takes the parcel from the line's hand-over, so it is in transit too.
- A universal provider's copy of its rows under JS Express's name, which answers when the tracker
  fails, takes the stage the map gives and its English, and a recorded gap stays `pending`.
- Each row carries a code, kept as its `provider_code`. Most rows are `OIT` whatever happened, so a
  code gives a stage only to a wording the map lacks, and only where it settles one alone: the
  order's data, the collection, the round, the pickup point, a failed attempt and the delivery.
  A bare "Collected" or "Received" names neither who took the parcel nor where: under `OIT` it
  is a line's agent taking the parcel on, in transit, and under a code that settles the stage, the code reads it.
  A row worded with a bare number is a partner's code without its words: under `OIT` it names no step.
  USPS's "Accepted at USPS Facility" under `OIT` is the last mile taking over a parcel already on
  its way, so it stays in transit rather than stepping back to accepted. So does the driver's "Picked up by
  the driver", as from the parcelshop the parcel waited in, and any other pickup worded as an acceptance after
  the parcel has moved.
- The delivering depot's receipt comes before each round and again after a missed delivery. It is a
  notice that keeps the stage of the scan before it with no source of its own: in transit before a
  round, and after a missed delivery the miss, as the parcel waits for the next round or the
  recipient's request, so it does not step back to in transit. The recipient's redirect after the
  third miss moves the parcel on. USPS's reminder to book a redelivery is such a notice too.
  Before JS Express collects the parcel, a row the map records as moving nothing keeps the order's
  stage the same way: read by its words alone, a partner's "Processed", its record of the parcel's
  data a second after "Shipment Data Uploaded", came as a move before the collection.
  The tracker lists rows by wall clock, so such a row on another clock can sit under the collection
  it follows: "Shipment not yet received or processed", filed for the destination courier a minute
  after the sorting centre's scan. Dated to an instant, it keeps the stage the parcel had by then.
  A call to the recipient ("Consignee Contacted") moves nothing:
  the miss at its second still leads. Nor does DHL's record that the recipient chose a Packstation as
  the new delivery address, or a preferred place or neighbour.
- JS Express's own notice that the address is wrong or unclear, or that the courier found no access,
  and the recipient should call its local office is an exception: the parcel waits for the recipient's answer before it is returned or disposed
  of. A round the destination courier missed is its own scan: "Wrong address" under `DDE` after the
  parcel went out is such a miss, and the courier's hub storing the parcel in the same minute moves nothing.
- The waybill's `estimateArriveTime` is the expected delivery, its day alone since a clock after
  it names no zone. Straightship's round gives its own day in the town's province instead, while
  the parcel is on it. A later day a courier books in a row's words, as iMile's "Scheduled to 2026-12-09"
  after a missed delivery, takes its place.
- Partners' records of the parcel's data move nothing and have no stage. Straightship's "Package
  will be delivered before 9:00pm" is its driver's round, out for delivery, as Straightship's own
  map reads it.
- A courier's announced return, such as Colissimo's "Il va être retourné à l'expéditeur", USPS's
  "Return to Sender Processed" or JS Express's "Return to Sender", is an exception: the parcel is
  returned only once a scan has it back with its sender. The rows after it are the way back: a
  move, a round or JS Express's own "Arrived, awaiting collection" is the return under way, an
  exception, and a delivery is the parcel back with its sender. JS Express can write its own note
  while the courier still tries: a round after it from a town the parcel already went out in is a new
  round. China Post's delivery back to the sender's office comes under the delivery code and is
  returned by its words.
- A delivery keeps a clause naming who took the parcel, as iMile's receiver type or a courier's
  "signed by", and is staged without it. The name in it is the signatory, except iMile's types
  that name a place, such as a mailbox. A row stored without the clause is taken over by the
  row with it. J&T Express Germany's delivery names the neighbour who took the parcel ("Der Name des
  Nachbarn ist【…】"), the signatory too. A row keeps the phone it gives, such as the local courier's in JS
  Express's notice, whose English takes it in brackets, and is staged without it. A phone's label with nothing after it, "当地电话：" or
  "Local phone number:/", is left out.
- Where USPS's or GOFO's delivery says it left the parcel ("Delivered, In/At Mailbox") is the
  `delivery_note`.

## Limitations

- The reply has no summary, weight or service, and does not name the destination courier.
- The delivery photos and the shop's order number are not read.

## Numbers

JS Express waybills are `JSE`, two capital letters, ten digits and `YQ`, the layout 17FEIA,
WanbExpress, SFC and CJ Packet use with prefixes of their own. On its line to Amazon's
warehouses, `FBA` comes before the two letters; the tracker answers those waybills whole and
17TRACK names JS Express for them. The `JSE` prefix is JS Express's own, so `js-express-1`
claims both layouts. A letter O typed among the ten digits is a zero, and a zero typed for the second
letter is the letter O: the tracker knows such a waybill only as JS Express writes it, and
`normalizeTrackingNumber` reads it so. So is a waybill typed with a slip in its last two letters, as
`QY` or `Y`, which no carrier issues: it is read with `YQ`
([`letterSlips.ts`](../../core/detection/letterSlips.ts)). Readers also type one digit too few or too
many, and have added the whole waybill minutes later, or leave out one of its two letters. The
tracker holds no such waybill, so the adapter refuses it before asking. Since `JSE` is JS
Express's own, `js-express-mistyped` names JS Express for it, and the refusal tells the reader to
check the number.

A waybill given without its J is no such slip: iMile's tracker knows a parcel JS Express handed it by
that shorter reference. `js-express-without-j` offers JS Express for it beside iMile, and the adapter
asks with the J. JS Express is the origin ([`origins.ts`](../../core/catalog/origins.ts)): its lookup also holds
the scans before iMile's, so it is taken where both know the number, and iMile where JS Express doesn't
answer. The samples and their sources are in [`numbers.json`](numbers.json).

## Testing

`npm run test:carriers:live -- carriers/js-express`, with `JS_EXPRESS_TRACKING_NUMBER` set
outside the repository. Optionally set `JS_EXPRESS_DELIVERED_NUMBER` to check a delivered
waybill and `JS_EXPRESS_UNKNOWN_NUMBER` to check a number the tracker does not know.
