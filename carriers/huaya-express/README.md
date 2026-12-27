# Huaya Express

Tracks shipments of Huaya Yuntong International Freight Forwarding (华亚运通国际货运代理有限公司),
a Guangzhou forwarder that brands itself Huaya Express and whose site is hyytgz.com, on its own
tenant of the Hualei (华磊) forwarder platform. The client is shared with
[GZYL](../gzyl/README.md), whose README describes the platform; this carrier keeps its host and
status map.

## How it works

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>` on the tracker at
   `193.112.176.17:8082`, which the site links, then, when the interface holds no row for the
   number, one POST of the same `documentCode` to the tracking page `trackIndex.htm`, which
   settles not-found ([hualei.ts](../gzyl/hualei.ts)).
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The tracker answers plain HTTP only, on a bare address. No account, key, cookie, CAPTCHA or
browser is needed.

## Notes

- The status map lists the English rows universal providers relay from the tracker, from the
  warehouse scan in Guangzhou to the hand-over to the local carrier in the destination country,
  and the destination carrier's label row the tracker shows before the warehouse scan. That row
  is written at "US, SYSTEM, SYSTEM", a place the platform reads as none, repeated at the head of
  its wording, which is read without it. The tracker writes the warehouse receipt in Chinese,
  "到达收货点", which the map lists too. The tracker can write an accented letter as "?",
  as in its Swedish Early Bird row, and the map reads either spelling.
- The tracker's Chinese rows carry a scan template, so readers outside China get them in their
  language. Two have none: the wait for a flight, which no template describes, and the flight
  row, whose landing day a template cannot carry.
- The warehouse entry and exit after the receipt ("已入库,…", "已出库,…") are rows of the
  platform's custom track product (kind CO_C_CR), written with their own Beijing clock before
  it comes. They stay planned steps, never scans, even once that clock has passed.
- On the line into Germany the tracker writes its own steps in Chinese, from the airport to the
  hand-over to DHL's warehouse ("已交仓"), and then copies DHL's English sentences. A flight row
  names the day it is due to land, which the map reads as an ellipsis. Another line adds an English
  sentence to each Chinese one, in words that change from one parcel to the next: the Chinese decides.
- DHL's sentences come on DHL's wall clock, as [JRT's](../jrt/README.md) do on the same platform:
  each is written at the platform's next 4-hourly poll after its German time, where Beijing time
  would put it seven to ten hours later. Without a town, DHL's rows from Germany before the parcel
  leaves (the sender's data, the announcement, the parcel centre of origin) are read on DHL's
  German clock and the others on the destination's. The platform can add its own copy of the sender's
  data without a place, on Beijing's clock: it is left out beside DHL's row of the same minute.
- DHL's "The shipment is returned to the sender" row starts the way back, an exception, as is a move
  after it. DHL's delivery "from the parcel center to the business customer" is then the return
  delivered to the sender, and reads as returned.
- On the line into the United States the delivery partner's rows name the country, town and
  facility ("US, BENSENVILLE, ORD HUB") and come on that town's wall clock: each is written at the
  platform's next 4-hourly poll after its American time, where Beijing time would put the round
  on the evening before. They keep their wall clocks, which the town dates. Another partner's rows name
  the state alone ("US, IL"), whose zone dates them. SpeedX's name the town and its ZIP code
  ("Example Town, IL 60000") and are on its clock by the same poll; the label at such a place is made
  as the parcel is received in China and stays on Beijing's.
- USPS's rows on that line keep the wall clock of the facility they name, the one USPS's sentence
  states ("on December 3, 2026 at 8:18 pm"); a facility named without its state ("SOUTH HOUSTON PROCESSING
  CENTER") is on its town's clock, and a move between two facilities, without a place, or a town of a
  name several states have on that of the facility before it ([usps-rows.ts](../gzyl/usps-rows.ts)).
- On the line into Mexico the tracker copies J&T Express Mexico's rows in Spanish, the town and the
  site in brackets, as [JRT's](../jrt/README.md) do on the same platform: they come on J&T's clock
  in Mexico City, the one its own tracker answers on, and are written in a batch the next afternoon
  on Beijing time. The map reads their towns and sites, and the courier and phone of the
  collection and of the round to the recipient's home, as ellipses; J&T's collection of the cleared
  parcel is in transit.
- The destination's carrier's rows under its country's code alone ("FR"), in its own language, as
  Colissimo's, PostNL's or Early Bird's, come on that country's wall clock: each is written at the
  platform's next 4-hourly poll after its local time, where Beijing time would put a letterbox
  delivery in the night. They keep their wall clocks, which the country dates. The tracker's own
  steps abroad under such a code are in Chinese and stay on Beijing's clock.
- Australia Post's rows, copied under their towns, stay on the platform's clock: no record shows which
  clock they keep. Its receipt and approval of the line's data are notices, which move nothing.
- CTT Express's notices of a parcel it awaits come on Madrid's clock, on a parcel to Portugal too: there
  they follow the receipt in China by an hour or two, where Beijing's clock would put them before it.
  One without a place is the platform's copy, at the second of its order data, and stays on its clock.
  PostNL's rows at "THE NETHERLANDS" come on the Netherlands' clock by the same poll.
- PostNL's records of an item, which name no country in its own feed, are copied at the destination's code
  ("AR") on a line beyond Europe: at the shipper's warehouse, pre-advised, ready for shipment and "The item is being
  processed". They name no place, as the parcel has not been there, and keep the clocks PostNL's feed has
  for them ([PostNL](../spring-gds/README.md)): Amsterdam's, but UTC for the processing record, which then
  follows the acceptance centre's scan by minutes as it does there.
- On the line into Norway the delivering carrier's pickup and delivery name no place. They are dated
  on the destination's clock: Beijing time would have a parcel collected there before six in the
  morning.
- On the line into Italy the last mile's rows name the town and its province's code ("ROMA (RM)"),
  the depot that delivers ("dalla sede operativa di …") or a postal centre, in Italian, and come on Italy's clock: each is written at the platform's next 4-hourly poll after
  its Italian time, where Beijing time would put it seven hours early. On a parcel to Italy they are
  dated on Rome's zone; elsewhere they keep their wall clocks for the place to date.
- On the line into the United Kingdom the last mile's rows name a Royal Mail office ("<town> MC",
  "<town> DO", "PSC <town>") or parcel hub and come on the UK's clock: each is written at the platform's first
  or second 4-hourly poll after its British time, where Beijing time would put "Due for delivery
  today" at eleven the night before. On a parcel to the United Kingdom they are dated on London's
  zone; elsewhere they keep their wall clocks for the place to date. Royal Mail's record of the
  parcel's data ("Shipment Data Processed") moves nothing: it can come hours after the delivery.
- On the line into France the tracker copies GOFO's rows in GOFO's English under the town ("Lille"): the
  sorting centres, the regional depot and, as GOFO words them, the round and the delivery. They come on
  France's clock, the one GOFO's own reply states: each is written at the platform's next 4-hourly poll after
  its French time, where Beijing time would put it seven hours early. On a parcel to France they are dated on
  Paris's zone; elsewhere they keep their wall clocks for the place to date.
- On the line into Denmark the tracker copies DAO's announcement of the parcel ("Shipment created, awaiting
  registration") under "DK" minutes after the receipt in China, as DAO's own tracker words its registration. It
  moves nothing and names no place, since the parcel is still in China, and keeps DAO's Danish clock. An Post's
  ("We have received information about your incoming item from the sender"), copied under "IE" on the line into
  Ireland, is read the same way.
- Other scan times are wall clocks without an offset on the platform's Beijing clock and are read
  on it; a row dated after the lookup is held back.
- 17TRACK names the forwarder GZHY, which is kept as an alias.

## Limitations

The hand-over row names neither the local carrier nor its number, so tracking stops there unless
the record names a delivery channel. On the line into France the record names neither GOFO nor a GOFO
number, and GOFO France's tracker knows none of the record's own numbers, so its rows come only as the
tracker copies them, up to four hours late. No public number has been found, so the reply's fields are
known from the platform.

## Numbers

Huaya Express's waybills are HYYT, twelve digits and GZ: the forwarder's initials, the ones in its
domain, and Guangzhou's. No other carrier issues the layout, so the rule has high confidence. HYTY
for HYYT is a slip no carrier issues either, and is read as HYYT ([`letterSlips.ts`](../../core/detection/letterSlips.ts)). The
corpus holds a made-up number in the shape of a parcel a universal provider files under the
forwarder.

## Links

A link to the tracker's page with the number in its `documentCode` parameter names Huaya Express.
The tracker is plain HTTP on a bare address, so portal links use plain HTTP, and the weekly canary
lists the carrier instead of probing it.

The help link is the contact page on hyytgz.com, the company's own site, over plain HTTP as that
site serves no HTTPS.

## Testing

`npm run test:carriers:live -- carriers/huaya-express`, with `HUAYA_EXPRESS_TRACKING_NUMBER` and
optionally `HUAYA_EXPRESS_UNKNOWN_NUMBER` set outside the repository.
