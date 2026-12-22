# SHENGAO

Tracks shipments of 盛傲物流 (深圳市盛傲国际物流有限公司, Shenzhen Shengao International Logistics),
a Shenzhen cross-border forwarder whose site is shengaoguojiwuliu.com, on its own tenant of the
Hualei (华磊) forwarder platform. Universal providers name it SHENGAO. The client is shared with
[GZYL](../gzyl/README.md), whose README describes the platform; this carrier keeps its host and
status map.

## How it works

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>` on the tracker at
   `www.shengaoguojiwuliu.com:8082`, which the site's tracking box posts to, then, when the
   interface holds no row for the number, one POST of the same `documentCode` to the tracking page
   `trackIndex.htm`, which settles not-found ([hualei.ts](../gzyl/hualei.ts)). For a parcel only
   announced, the page can show the shipper's reference alone: it then answers the one number
   its form echoes.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The tracker answers plain HTTP only. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- The forwarder's own rows are its Shenzhen warehouse's receipt (`ARRIVAL`) and departure
  (`SHIPMENT`), in Chinese; they are shown in the English the platform's other tenants give them,
  and the map reads both. Between and after them the tracker copies the line's rows, from its
  Shenzhen sorting centre through the flights and customs, and the last-mile partner's in the
  destination country, all without a kind code. iMile's copied rows are its step label, a comma
  and its sentence, which iMile's map reads. The line's rows that book or estimate a flight's day
  are forecasts: the parcel keeps the stage of the row before them. So does a row without words,
  which the tracker shows by its place alone, a country's code.
- Another line writes its rows in Chinese and English. Its domestic warehouse's receipt follows
  SHENGAO's own receipt and departure, so it is in transit, not a second acceptance.
- Rows are read on the platform's Beijing clock, most copied rows too: the platform
  writes iMile's, and Royal Mail's at an office alone, hours after their clock, which on the
  destination's clock would still be ahead of the writing. Royal Mail's scans under `GB` and La
  Poste's sentences are on their own clocks, and on the line that hands over with "Delivery to final
  service provider" the deliverer's rows, without a place, on the destination's: on Beijing's their
  rounds would deliver before dawn. GOFO's rows in the United States, placed by town and state, are another exception. The
  platform writes them days later, and on Beijing's clock a round that left its station in the
  afternoon would deliver in the middle of the night, so they keep GOFO's wall clock, dated on the
  zone GOFO gives the station or by the place. One written less than twelve hours after its clock
  stays on Beijing's. SwiftX's hub, warehouse, round and delivery scans, placed at a town alone, keep the
  town's clock too.
- The record's product name is the service name. Records name no channel or transfer number, so
  no delivering carrier is handed over. The tracker also finds a parcel by the shipper's
  reference, and then names the SHENGAO number.

## Limitations

The last-mile partner is not named and its number is never shown. No delivery estimate or
weight. Recognition does not ask it: its rule needs no confirmation.

## Numbers

Its tracking numbers are SA, ten digits and GJ: SA for Sheng Ao, GJ for 国际 (international). No
public source shows a whole one, but the tracker gives a parcel the app tracked that number as its
own, beside the shipper's reference. The shape is fixed and no other carrier's rule takes it, so
the rule has high confidence. The corpus holds a made-up number in that shape. A shipper's
reference, which the tracker also finds, matches no rule: such a parcel is chosen by hand, by a
universal provider's carrier name, or from a link to its tracker.

## Links

The tracker's `trackIndex.htm?documentCode=` (also under `/en/`) opens one number, so a pasted link
to it names SHENGAO. The tracker is plain HTTP, so portal links use it, and the weekly canary lists
the carrier instead of probing it.

## Testing

`SHENGAO_TRACKING_NUMBER=… npm run test:carriers:live -- carriers/shengao`, with the number set
outside the repository. The unknown-number case asks for an invented number, or
`SHENGAO_UNKNOWN_NUMBER` when set.
