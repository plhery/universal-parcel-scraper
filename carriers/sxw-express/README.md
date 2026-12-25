# SXW Express

Tracks shipments of SXW Express (深圳胜兴旺供应链管理有限公司, Shenzhen Shengxingwang Supply Chain
Management), a Shenzhen forwarder whose site is sxwexpress.cn. 17TRACK names it SXW Wuliu.

## How it works

The site's tracking page is SXW's own tenant of the Hualei (华磊) platform at
`www.sxwexpress.cn:8082`, over plain HTTP. The adapter is the platform's
([hualei.ts](../gzyl/hualei.ts)) with this carrier's host and status map:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

## Notes

- A record keeps SXW's own number in its invoice field and the delivery carrier's in its tracking
  number, with no channel named. A GOFO number there (`GFUS` and fourteen digits), or as the
  channel's transfer number, is GOFO's last leg in the United States, so the result names GOFO
  with it. A channel name does not change that unless it names another carrier. GOFO alone issues
  the shape, and its own tracker answers for the number, so the record's destination is not checked.
- On the line to New Zealand the tracking number is Aramex New Zealand's (`MX` and ten digits).
  Aramex knows the parcel only from its customs clearance on, whose rows SXW copies, so the number
  is passed on as the delivery carrier's once a row places the parcel outside China. Before that,
  asking Aramex about it finds nothing, and universal providers do not know the parcel either, so
  detection lists SXW as an origin of the label and tracking asks it while Aramex has nothing.
- The tracker writes the line's English rows beside the platform's Chinese ones; the status map
  reads both. The platform's Chinese rows show the English the platform's other tenants give
  them, such as "Arrived at the receiving point".
- Rows are read on Beijing's clock until the first row placed abroad: one whose place ends in
  another country's code ("…, GB", "AU"), an airport outside China named by its code alone, as
  the line's landing ("MEL"), or an Australian suburb and its state, as SXW copies Australia
  Post's rows. From that row on, rows keep their wall clock, which the places then date: the
  partner abroad gives the destination's, and so does the delivery carrier whose rows SXW copies
  after them. Read on Beijing's clock, an Australian row would come before
  the platform wrote it, and Royal Mail dates the acceptance SXW copies at that wall clock in the
  UK. The identity policy lets such a row take over the one earlier releases stored on Beijing's
  clock. The line's order row, placed by the destination's code alone ("ES", "CA") as the
  shipment's data comes in, is not the parcel abroad. In Spain, the delivery carrier's own
  copies of its rows, the order row's included, fall on the Beijing clock SXW writes them at.
- A row at an airport abroad that it names in full ("Doha Hamad International Airport") keeps its wall
  clock before that first row too: on Beijing's, the flight there from Hong Kong would take half
  its time.
- The flight's rows at Auckland's airport ("AKL": "Flight arrived", "Freight collected") are on Beijing's clock, as
  the take-off from Hong Kong is: on New Zealand's, the flight would take five hours instead of ten and a half.
- SXW can list a site's receipt and its dispatch or processing, all at one second, in either order: the receipt
  comes first.
- Emile's waybill row in Canada, at the place "CA", keeps Emile's UTC digits: Beijing's clock put it
  eight hours before Emile's own row of it.
- A customs row can give "海关", Chinese for customs, as its place. It is a word, not a place, so
  the row has none, and it takes over the row earlier releases stored at that word.
- A last-mile partner's rows name its sites in brackets, as iMile's delivery centres or J&T
  Express Malaysia's drop points and transit centres. The status map reads each site as an
  ellipsis, so every site's row takes the same stage. So does it read Packeta's depots and
  branches and PPL's depot, named in the wording of the Czech rows.
  iMile's rows take the stage iMile's own map gives them.
- PostNord's and Bring's row that a parcel has arrived at a place it names is the shop the recipient collects it
  from: PostNord's tracker codes that scan as ready for pickup. A depot or a terminal is not.
- InPost's note that the parcel goes to the recipient's chosen locker comes before the parcel
  leaves China. It moves nothing; the locker's own arrival says when the parcel can be collected.
- Australia Post's rows are on the clock of Australia's east coast wherever the suburb lies: SXW's
  copy of a Queensland row reads an hour later than Australia Post's own, a Victorian row the
  same. They are dated on that clock, while the line's own rows at an airport keep the airport's.
- J&T Express Australia's rows come without a place on the platform's Beijing clock, like SXW's own:
  read on the destination's clock, they came three hours before J&T's own scans. A row in J&T
  Australia's words, in a history with one of them that no other carrier writes, stays on Beijing's
  clock.
- Swiss Post's rows come without a place, on Switzerland's clock, its notice of the posting before the
  line's flight: Beijing's put them seven hours before Swiss Post's own. PostNord's rows in Sweden
  ("The shipment item …", or a place ending in "BREVTERMINAL") are on Sweden's clock for the same
  reason; those in Denmark are on Beijing's.
- Early Bird's rows, from "Early Bird has received your package" on, are on Sweden's clock too. No
  channel names Early Bird, so that row makes it the delivery carrier of the record's number.
- Aramex New Zealand's customs notices, written before the parcel lands, are on New Zealand's clock at
  "Auckland" and on Sydney's at "AU Auckland". The line's rows after them stay on Beijing's.
- DPD Poland's rows come in DPD Poland's English on Beijing's clock too, some at a depot's airport
  code. Read on the destination's clock from the first of those on, they came seven hours after
  DPD Poland's own scans, the round after the delivery. In a history with words only DPD Poland
  writes, its rows stay on Beijing's clock.
- Hermes Germany's rows, placed at its sites ("LC, …, DE", "ZSB, …, DE"), are on Beijing's clock as
  well: read on Germany's, they came seven hours after Hermes's own, some after SXW wrote them.
- GOFO's rows, from the first that names GOFO on, are on GOFO's clock. SXW takes GOFO's Pacific
  clocks for Eastern ones before writing them on Beijing's, so read on Beijing's clock its copies
  came three hours before GOFO's own scans. The row's clock is put back on Eastern time and read
  as Pacific, then shown on the station's zone as GOFO's adapter shows it; a row with no place
  stays on Pacific time.
- GOFO Canada's rows, placed by a town and its province, are at the wall clock of the zone GOFO
  names for the scan, unconverted, with British Columbia still on Pacific time: SXW's copies there
  came an hour before GOFO Canada's own scans on Vancouver's clock, which stays on UTC-7. They are
  dated on Pacific time in British Columbia and on the station's zone elsewhere, and shown on the
  station's zone; a row with no place takes the first Canadian station's. GOFO can name another
  zone for one scan, such as Denver's at a hub near Vancouver, and that row comes an hour late.
- The seller can take a parcel back at the origin ("Returned parcel has been recieved by shipper")
  and send it again under the same waybill. The row reads as returned while it is the newest; once
  rows follow it, it is an exception and the rows after it lead, since an app holds a return over
  the moves that follow one.
- A row at a place with no words, only a mark such as ".", or none, reads as that place and moves
  nothing; a row stored with the mark is taken over by it.
- DHL Paket's rows, which SXW copies in DHL's English for a parcel to Germany, are on Germany's
  clock from DHL's first scan in a parcel centre on, whatever their place: read on Beijing's clock
  when no row before them places the parcel abroad, they came seven hours before DHL's own scans
  of the same steps. Its notices before that scan, such as the sender's data ahead of the line's
  flight, are on Germany's clock too when they name no place. On the line whose parcels are
  "received at Shenzhen Sorting Centre", DHL's rows are on Beijing's clock: Lianyu International's
  tracker has the same line's, and its round there comes in Germany's working day only when read so.
  Royal Mail's "SHIPMENT RECEIVED IN DEPOT" at a mail centre ("… MC") is on Beijing's clock on that
  line too, which gives the second of Royal Mail's own scan; its other rows there keep the UK's.
- Some lines run through CNE Express, whose rows SXW copies ("Departure Scan", "Arrived At The
  Delivery Company"). CNE's tracker does not know SXW's numbers, and SXW's record gives the last
  mile's number rather than CNE's, so there is no hand-off to CNE to follow.
- In Finland, the place of "DELIVERED_TO_LOCKER" is the street of the locker the parcel waits in, so it
  is the `pickup_point`.
- A not-found leaves the enabled universal providers to answer.

## Limitations

HTTP recognition does not ask it.

## Numbers

No public source shows a whole SXW Express number. Its waybills have `SXW` and twelve digits;
the corpus holds a made-up number in that shape. `SXW` is the company's own code, the one
17TRACK files it under, so the rule names SXW Express with high confidence. The low rule for
Aramex New Zealand's `MX` labels only lists SXW beside Aramex, whose numbers they are.
A letter typed after the twelve digits is left out ([`letterSlips.ts`](../../core/detection/letterSlips.ts)).

## Links

Tracking links open the tracker's `trackIndex.htm` with the number as `documentCode`, over plain
HTTP. The site answers plain HTTP only, so portal links use it, and the weekly canary lists the
carrier instead of probing it.

## Testing

Set `SXW_EXPRESS_TRACKING_NUMBER` (and `SXW_EXPRESS_UNKNOWN_NUMBER` for the not-found answer)
outside the repository and run `npm run test:carriers:live -- carriers/sxw-express`.
