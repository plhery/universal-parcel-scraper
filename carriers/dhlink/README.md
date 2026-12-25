# DHLink

DHLink (驼飞侠), DHgate's logistics arm, takes marketplace parcels in at its warehouses in China
and the United States and sends them on its own lines or through posts and line providers to a
last-mile partner such as USPS, Royal Mail or SwiftX. Tracked through the lookup its tracking
page makes.

## How it works

1. `direct`: one `POST https://www.dhlink.com/stage-api/trbiz/track/queryTrack` with
   `{"trackNos":[number],"state":"","language":"EN"}`, as the tracking page's script sends it.
   It needs no cookie, token, key, account or browser. The JSON reply holds the parcel's
   numbers, countries and rows.
2. `retry`: one more try when the request fails to reach the site or hangs. The first try gets
   half of the budget.

- The lookup finds a parcel by its tracking number. A DHLink number (FC and thirteen digits)
  finds it only when it is also the tracking number, as on DHLink's own line; the last leg's
  number finds nothing unless the parcel carries it as its tracking number, as parcels under
  SwiftX's own number do. A line provider's number can be the tracking number: `XZG`, nine
  digits and `WL` is one; `YLUS` and ten digits, `QH`, twelve digits and `FS` (Foshan Qianhe's,
  which [its own tracker](../fsqh/README.md) knows first), `YF`, ten digits and `CN`, and `ZZ`,
  ten digits and `CN`, on US lines GOFO delivers, `EYT`, ten digits and `HZ`, and KTD's `KTDWE`
  and ten digits, on lines SwiftX delivers, and `YHKJ` and ten digits, on a line to Britain,
  are others. Boyuan's `BY`, fourteen digits and `CN`, which a provider attributes to DHLink on a US
  line, and Tuodatong's `TDT`, ten digits and `CN`, which it attributes to DHLink on an air line
  from China, are asked too, as is `YLE`, two letters, ten digits and `YQ`, a line a provider names
  YLE beside DHLink, `AUS`, two letters, ten digits and `YQ`, on a US line GOFO delivers, which it
  names Asus International beside DHLink, `QYE`, two letters, ten digits and `YQ`, on a US line
  17TRACK names QYEXP beside DHLink, `CYS` and eleven digits, on a US line UniUni delivers, which it
  names beside DHLink and UniUni, `JAS`, eight digits and `CN`, on a US line, `JASING` and eight
  digits, on a US line GOFO delivers, `XYL`, nine digits and `CH`, on a line to Switzerland, `HLS`
  and eleven digits, on a line from Guangzhou to Germany, `SMZ`, thirteen digits and `ZQ`, on a US
  line a provider names SMZ and GOFO beside DHLink, and `LIB`, nine digits and `YN`, LiBaoTongXu's
  numbers on a US line, which a provider names LIB beside DHLink. YouBang Express's `YB`, ten digits
  and `CN` are DHLink's too: its tracker holds YouBang's warehouse rows at the same clocks and the
  rest of the journey, so a preferred rule has recognition take DHLink over
  [YouBang](../youbang-express/README.md) when both know a number. Juxi Express's waybills, `JXC`,
  two letters, ten digits and `YQ`, are numbers DHLink's tracker knows when it carries the parcel.
  Juxi issues them and detection names it, but only universal providers track Juxi, so DHLink's
  preferred rule still has recognition ask DHLink, on the lines it has carried parcels for: `US`,
  `YI`, `YT`, `ZI` and `ZO`. Most Juxi parcels on those lines are not DHLink's either, and their
  serials don't tell which are, so each costs a recognition request; the other lines have given
  DHLink none. HGD's waybills, `HGD`, two letters, ten digits and `YQ`, are on the same platform:
  DHLink holds HGD's rows with their China clock, and adds the last-mile carrier and its number that
  HGD's tracker leaves out, so a preferred rule has recognition take DHLink over
  [HGD](../hgd/README.md) when both know a number. Their rules are low confidence, so DHLink is
  asked before it is named, except YLUS's: every parcel seen with such a number has been DHLink's,
  some for days before its first scan, so that rule names DHLink at once. Providers name XZG, QYEXP
  and Asus International for their numbers, so they are aliases and their hint asks DHLink. YLE is
  not one: it is Yalong's code, whose own waybills [CLA's tracker](../cla/README.md) follows. The
  two letters `YF` are too thin a mark of a company to be one. LIB is not one either: LiBaoTongXu
  (莆田市利葆通旭供应链有限公司) is a Putian forwarder with its own tracker on the Hualei platform, and DHLink
  carries only some of its lines.
- The parcel counts only when the number asked is its tracking number or its DHLink number:
  the search can find a parcel by its other numbers.
- An empty parcel with state 1 is the unknown-number answer. For a DHLink number or a last
  leg's number in the partner table it is inconclusive, since the search gives it for parcels it has too. It
  then carries the reason `portal_not_found`, so a consumer can tell DHLink's answer from an outage. A
  refusal in the envelope is inconclusive.
- DHLink lists a parcel whose order it holds before any scan: the parcel under the number asked,
  often with its last leg's number, no rows and the state of an unknown number. The number is
  known, so the answer is no history with the reason `listed`, proposing the last leg as the
  hand-off when the partner table maps it. Rows that are only notices, such as the flight DHLink
  books, leave the parcel listed too.
- DHLink's firewall answers clients it refuses, such as a headless browser's User-Agent, with a
  block page and HTTP 403, on the page and the lookup alike. A block is a challenge, never a
  missing parcel. Redirects are not followed.
- Recognition makes the same request. A parcel listed under the number asked, before a scan, is
  known to it, without an activity date. The empty answer for a DHLink number or a last leg's
  number settles nothing, as in tracking.

## Notes

- Each scan comes once per feed that relays it: DHLink's own, the post's in English and in
  Chinese, the line providers'. One feed can send a scan in two formats. Rows that share a
  clock are one scan; the adapter keeps the row with DHLink's node, else English, else a place,
  else the longest wording. DHLink's own export clearance and airport rows in Chinese show the
  English its nodes give them, and a wording in both languages shows its English half.
- A row with a node is read by its code, else by the node's name. Other rows are read by
  DHLink's wordings, GOFO's relayed ones and China Post's Chinese ones, else by the shared
  rules, which read the other partners' relayed English. The hand-over to the US partner ("delivered to UPS/USPS/Fedex"),
  the last-mile partner's pickup and China Post's hand-over to the airline are transit. The
  node after that pickup, `DE002` ("Pending delivery", worded "Out for delivery"), is transit:
  DHLink records it once the partner has the parcel, not when the partner's round starts. It
  can come a day or more before the partner's first hub scan, beside the partner's scans
  between its hubs a day or more before the round, and after DHLink's own trucking and
  warehouse on a US line it has stood for days with nothing after it. Without its feed's words only the round itself
  is out for delivery; a `DE002` after it keeps that stage, and one after the scan at the partner's last
  depot (DHL's delivery base, GOFO's regional facility in Europe, the destination post's "Overseas Delivery
  Office", a Royal Mail delivery office, whose place ends in "DO") is the round, as those partners' own
  trackers date it. One that is transit shows DHLink's name of the node, "Pending delivery". The status map
  leaves it to the adapter, since a row does not keep the scans before it.
- A row with a node keeps its feed's own words beside DHLink's (`originalInfo`), and they often say
  something else: a clearance under way or its broker's receipt under the clearance done, a wait at the
  departure airport under the export clearance, a clearance or an expected flight under the hand-over to
  the airline, the customs release or a new label under the last-mile partner's pickup. The adapter's list
  of such words gives the words shown and the stage, in DHLink's English for the step where it has one,
  with the feed's as the original ones. Words that are not on it say the node's own step or nothing sure,
  and DHLink's stay. A scan stored with DHLink's words keeps its row, since one node at one clock is one scan.
- Beside `DE002` and `DE001` any words the partners' relayed rows are read by count: a round, a
  hand-over or a post office's receipt under the pending delivery is told as what it is, and a delivery
  told there is one, whatever scans surround it. "Out for delivery" in DHLink's own spelling and "Delivered" alone
  prove nothing. Where the partner left the parcel ("Delivered, Door/Yard", "Position: Front door") is the
  delivery note. What a partner writes after it, whom to ask about the delivery and the fields of a door code, is left out.
- `QG002` says that import customs cleared the parcel, and comes at a place in China before the flight too. There
  it shows "Customs clearance completed", with DHLink's words as the original ones. A scan stored with those keeps its row.
- `DE001` ("Shipment has delivered") is not always a delivery either: DHLink writes it by the partner's
  code, and it has stood for GOFO's arrival at its delivery station, DHL's shop where the parcel waited
  for days, a CTT Express scan before the round and a scan in China before the flight. When a node
  comes with the partner's own row of the same scan, that row gives the words and the stage. Without
  one, the first `DE001` after DHL's attempt that announces a pickup is the shop and the next the
  collection, and one followed by a round or an attempt, or by any scan more than a day later when no
  round led to it, is transit; closer scans can be earlier ones on another feed's clock, so the
  delivery stands. DHLink's delivered count is not trusted over a `DE001` read so, and one read so shows
  "In transit" or "Ready for pickup" instead of DHLink's words.
- USPS's record of the label a US line makes ("USPS Awaiting Item, Shipping Label Created"),
  relayed with the label's town first while DHLink's warehouse in China still has the parcel, is a
  notice: it keeps the stage of the scan before it, with no source of its own, and has no place, so
  the parcel does not appear in the United States before its flight.
  DHLink's delivered count makes the parcel delivered when the last row says less.
- A line on the Hualei platform writes an order row (`货物电子信息已经收到`) when the parcel's data
  reaches it, and a partner a label. Before any scan they are registered; written after DHLink
  took the parcel they are no step back, as for every carrier
  ([ARCHITECTURE.md](../../ARCHITECTURE.md#status-model)). A receipt after the parcel moved on,
  such as China Post's once the warehouse sent it off, is transit.
- Clocks have no offset. DHLink records each row on Beijing time (`createDate`), seconds after
  the clock of a row scanned in China. A scan with a place in China is read on Beijing time, and so is
  a row without a place between two such scans, as a line's warehouse bagging the parcel for its flight
  can be: the parcel has not left China.
  So is every scan of a parcel whose last-leg number is SwiftX's: DHLink relays its scans on its
  own clock, however late it records them, and its rounds and deliveries are recorded before a
  US reading of their clocks, and every scan of a parcel YWE delivers, whose own tracker gives the same
  scans at the same instants. On a GOFO line DHLink's own rows are on Beijing time too, but its
  copies of GOFO's scans come from two feeds, on two clocks. How the row writes its town tells them
  apart, as GOFO's own times for the same scans show: a space before the state ("TOWN, ST,US") is
  Beijing time, and no space or no state ("TOWN,ST,US", "TOWN,US") GOFO's digits, on the clock of the
  state or of the station, as GOFO's adapter reads it. A parcel can have the first writing alone, with GOFO's
  digits. DHLink records the Beijing feed within hours, before the town's clock strikes the same
  digits, so when it recorded no such row that early, they are all on their towns' clocks. That feed also words
  GOFO's truck from one hub to the next as "Out for delivery"; straight after a hub's departure it is
  transit, shown in GOFO's own words, "In Transit to Next Facility". DHLink's node rows at such a town follow the same rule. So do the rows of the landing, which name the airport's town: read on Beijing time, a
  flight from Shanghai would reach Chicago in ten minutes. GOFO's label is on Pacific time, and a scan without a place
  after the first station row on the clock of the station row nearest it. A town whose clock neither
  its state nor GOFO's stations tell keeps its wall clock. One scan from both feeds is one row; where DHLink's
  pending delivery repeats a scan GOFO words itself, GOFO's words stay. The feeds cut or shorten some
  towns ("York" for New York, "INDH" for GOFO's hub at Lebanon, Indiana), which are shown in full. The rows are
  in the order of their instants once each has one. A partner's copy of a scan DHLink
  records can come too, on the partner's US clock, as SwiftX's hub scans do; a scan whose US
  reading is the instant of another with the same wording, in no other state, is that copy and is
  dropped. With
  another partner or none known, that other row must be read on Beijing time, as a pickup row
  recorded at once is. UniUni's scans can come twice, on its hub's clock, often after the hub's town, and on
  UTC: when a row read on UTC, before DHLink recorded either, is another's US reading to the
  second, with the same wording and compatible places, the pair is one scan on that US clock and the
  UTC copy is dropped. A wording that opens with the town and state its row's place starts with
  too loses them, so the place alone names them. Otherwise a scan a USPS
  office names with its state and ZIP code, or a pickup (`TQ001`) that names the partner's hub, is read on that state's time, unless
  the state spans several zones. A scan recorded before its clock could have struck at the
  destination, even in the destination's easternmost zone, keeps DHLink's own Beijing time. A line
  to south-eastern Europe goes through Pactic, a Hungarian shipping platform (see
  [Sameday](../sameday/README.md)): its data record, the arrival at its hub in Hungary ("HU HUB")
  and the line haul from there are read on Budapest's clock, where the destination's would put
  them an hour early. PostNord's scans, the rows that name a town, are on Beijing time, the
  instants PostNord's own tracker gives, while DHLink's rows of the landing on the same line are on Sweden's. On a line whose rows include
  an air waybill ("MAWB Received"), DHLink's rows of the landing, at Amsterdam's airport (`AMS`) or without a place, are on Beijing time
  too, in the US and in Europe: recorded at once, they come before any clock there strikes. Any other scan could be on either clock and keeps its wall clock in `local_time`; the newest
  scan's instant, when it has one, is the last update.
- A row still after the read at UTC+14, the earliest instant it can stand for, is dropped, and
  the delivered count is then not trusted. So is the flight DHLink books the parcel on
  (`预计配载航班…`, "Expected flight on …" or "Estimated loading flight time …"): it is written
  before the flight and is no scan. A row without words, only a clock in brackets or the empty label for its
  Chinese (`(中文:)`), is dropped too.
- The reply gives the last leg's number (`lastTurnNo`) but no partner, so the partner comes from
  the number's whole layout in an explicit table: `SWX` and eighteen digits is SwiftX, `GFUS`
  and fourteen digits is GOFO, fourteen digits from depots 0600 to 0619 is DPD
  Switzerland, and a USPS package barcode that passes its check digit is USPS, as on
  LiBaoTongXu's US line. `YWE` and fourteen digits with their check digit is YWE, `GFNL` and
  fourteen digits with theirs is GOFO Netherlands, and `1XL` and eleven digits is Sameday, as
  lines to the US, the Netherlands and Bulgaria give them. Sixteen digits with a GS1 check digit
  are Canada Post's PIN only on a parcel bound for Canada, since other carriers share the
  length. A digit (1, 3 or 9), `C`, four digits, a letter and six digits is Poste Italiane's own
  code only on a parcel bound for Italy, as is `5P` and eleven letters or digits, on a line where DHLink
  has shown no scan of Poste's, its delivery included. `GFIT` and `GFFR` and fourteen digits with their check digit are GOFO
  Italy and GOFO France. On a parcel bound there, a shipping code under DHL's prefix is DHL in Germany,
  `00`, four digits, `00` and fourteen digits is CTT Express in Spain, an S10 number ending in `SE` is PostNord in
  Sweden, and one ending in `GB`, but for Parcelforce's prefixes, is Royal Mail in Britain. Other numbers give no hand-off. A post's parcels, and USPS's on
  DHLink's own line, give no last-leg number. The partner is named under its number even when that is the number asked,
  so a host that filed the parcel under the partner reads DHLink's answer as an earlier leg.
  A parcel with no last-leg number whose tracking number has a partner's layout names that
  partner under it. SwiftX's own numbers come so, and DHLink records their scans after a US
  reading of their clocks: they are read as a parcel's with no known last leg.
- A place's postcode is a part of its own after the town, before the country ("SAMPLEVILLE, NY, 00000,
  US"); a Chinese place's is left out. Places lose placeholders such as a relayed label row's
  "SYSTEM", a forwarder's name a warehouse writes as its place (one ending in "EXP", "Express" or
  "Logistics") and the destination code feeds append to Chinese places, whether written in Chinese, as
  a province or city in Latin letters ("SHENZHEN, US") or as an airport's code ("PVG, US"). `CAN`
  alone on a parcel bound for Canada is the country, on the Canadian post's clock, not Guangzhou's airport. A place
  naming only the destination country is the parcel's, not the scan's: a Canada line's airline
  hand-over in China reads "Canada", and DHL's scans "DE DE". So is the code after `AMS`: lines to several
  countries land at Amsterdam. It is left out, and a scan stored with it, or with a placeholder
  or forwarder's name ("SYSTEM, US"), keeps its row, as does one stored with a forwarder's name beside
  its town once shown with the town alone. Wordings lose the row's own clock a node's wording ends
  with ("Shipment has delivered at …"); a scan stored with that clock keeps its row.
- Wordings keep their postcodes and the contact or signature details a post appends (the courier's
  name and phone, who signed): the stage, and which of a scan's rows is kept, are read from the words
  without them. Details only the row left out gives follow in brackets, `signed_by` names who took a
  delivered parcel, and `receiver_name` who a scan says it is for. A row stored without them keeps its
  row. The order id, the DHLink number and the feeds' and rows' ids are never read.
- The destination is the reply's `destCountryCode`, where DHLink writes Britain as UK; it is
  read as GB.
- A relayed USPS round, "Out for Delivery, Expected Delivery by 7:40pm" or "Between" two clocks,
  gives the expected delivery on its own day while it is the current scan and is read on the
  destination's clock: the day for "by", as USPS's own estimate is read, and the slot for "Between".
- The tracking link adds `lang=en`: the page shows Chinese otherwise.

## Limitations

- No delivery estimate besides a relayed round's, and no delivery time, weight, service, sender or recipient's address.
- A parcel asked by its DHLink number is inconclusive when it has another tracking number.
- The share links on tr.dhlink.com need DHgate's order id, which the adapter never sends.
- The progress rail and the origin are not read.

## Numbers

DHLink is DHgate's logistics platform. Its tracker labels its own logistics number, `FC` and
thirteen digits, as the DHLink number. On some channels that number is also the tracking
number, as on a parcel ParcelPanel's DHLink page offers. GOFO keeps it as the tracking number
of a DHgate parcel it delivers in the US, so the [GOFO](../gofo/README.md) adapter tracks it
too. `dhlink-1` suggests DHLink for it at
low confidence, since a two-letter prefix and a digit run can come from other systems. Other
parcels travel under the international number of the line DHLink books: a China Post number,
which postal detection handles, or a line provider's number in the same layout whose check
digit fails, which no rule claims. The tracker also gives the last-mile partner's number. On a
line to Italy the tracking number can be Poste Italiane's own `9C` code, which DHLink's tracker
follows to import customs, so `dhlink-9c-j` suggests DHLink for it beside Poste.

## Testing

`DHLINK_TRACKING_NUMBER=... DHLINK_UNKNOWN_NUMBER=... npm run test:carriers:live -- carriers/dhlink`
