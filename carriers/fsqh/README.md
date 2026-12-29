# Foshan Qianhe

Tracks shipments of Foshan Qianhe (佛山乾和国际供应链有限公司, FSQH), a Foshan forwarder, on its
lines to the United States and Europe, and from its warehouse in the United States.

## How it works

Foshan Qianhe's own tenant of the Hualei (华磊) platform answers at
`www.fsqh.hailei2018.com:8082`, over plain HTTP, the tracker its listings on TrackingMore and
Track123 name. The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with this carrier's
host, clocks and status map:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup: a row says Foshan Qianhe holds the number.

## Notes

- Rows in China, placed in Chinese, at `CN` or nowhere, or worded in Chinese, are read on Beijing's
  clock, and so is a row the platform stamped as it wrote it, its clock its writing's to the second:
  the warehouse's receipt and departure, which can name the warehouse in English. The rows the line copies from abroad, an airport, warehouse or hub named in English, keep
  their place's wall clock, and GOFO's label is read on Pacific time, as on other lines into the
  United States. A US partner's row the platform wrote less than twelve hours after its clock is the
  exception: no US clock is that close to Beijing's, so the row is on Beijing's clock, as a copy of
  GOFO's hub scan placed by town and state shows. A record copies all of GOFO's rows on one clock, so
  its other rows, the label included, are then on Beijing's too. The rows at an American airport's
  code are read the same way. GOFO's rows can name a town without its state: they are on the clock of
  GOFO's station of that name ([GOFO's list](../gofo/clock.ts)), and a round, named after the
  recipient's town, on that of the station that sent it out.
- The flight's landing in Europe, worded in Chinese at the country's code, is on that country's clock:
  on Beijing's, the flight from China would last four to five hours. The clearance and the hand-over
  after it stay on Beijing's: nothing shows which clock they keep. The air agent's rows there in English,
  from its notice of the landing to the hand-over after customs, are on Beijing's: other tenants of the
  platform hold such rows at the same digits, and the platform writes some hours before the
  destination's clock would reach them.
- The last mile's label is registered while nothing has moved, and in transit when the warehouse's
  receipt comes before it: a label written after a movement is no step back
  ([registration.ts](../../core/result/registration.ts)).
- A US partner's order ("Shipping Order Created.") is on the clock of the town it names in brackets, and
  so is its copy without the town: the line's own row of it, "Shipment information received", gives the
  same instant to the second on Beijing's clock.
- YWE's scans, copied without a place on a parcel it delivers in the United States, have the digits of its hub's
  clock, as YWE's own tracker gives them. The hub names its airport by code ("Parcel received by ORD01."), and
  the scans after it are on the same clock until another facility takes the parcel in; a facility without a name, as the
  station that delivers is, leaves them their digits alone. They read as
  [YWE's own map](../ywe/README.md) reads them.
- La Poste's scans, copied in French without a place, come on La Poste's own clock and are dated in
  Paris. Its label, that the parcel will be handed to it, stays on Beijing's clock.
- DHL's scans, copied in English without a place, have the digits of DHL's own answer: they are read on Germany's
  clock, and on the destination's once DHL has the parcel there.
- The line from the US warehouse copies its last mile's rows, USPS's or GOFO's, on Beijing's clock
  too: a scan USPS's own explanation dates at 12:40 pm Eastern daylight time comes at 00:40 the next
  day, and GOFO's scans and label come thirteen to sixteen hours after their place's clock. Every row
  of that line is read so. It is known by its warehouse's rows, which name a US state by its code,
  and by having no row in China. The line from China copies USPS's scans with the digits of the
  facility's own clock, as USPS's own reply gives them, and they are read on that, and its label on the
  clock of the service that made it, which USPS's number names ([clock.ts](../usps/clock.ts)). USPS's rows are known
  on any line by their places, which end with the country or a ZIP code, or by naming USPS. The tracker
  copies one scan up to three times, to the second and to the minute, with and without USPS's
  explanation after an arrow: the explanation, the ZIP code and the country are cut, and the scan
  counts once.
- A record holds the delivery carrier's number in its transfer field without naming a channel:
  GOFO's, USPS's or YWE's on the line to the United States, GOFO's or USPS's on the one from the US warehouse,
  Royal Mail's on the line to Britain, La Poste's or DHL's on the lines into Europe. Each is named
  only when its own rule claims the number whole.
- The flight row names the expected landing day, month first ("航班起飞，预计航班落地时间(11.22)"),
  and a booking row the flight's day ("预计安排2026-12-11 航班", "预计配载2月28日航班"); the adapter
  shows each in English with its day. A row in Chinese and in English is shown in English.
- On the line to Britain an air agent's English rows follow the warehouse's. Its pickup from the
  warehouse is in transit, since the warehouse has already received the parcel, and China's export
  clearance ("Domestic customs clearance") holds nothing. Its rows naming the booked flight's departure
  or arrival day ("Flight ETD …") are forecasts and keep the stage before them, as on ZXSY's line.
  Its customs agent's row, opened by the destination airport's code, is the import clearance under
  way, as ZXSY reads it.
- A postal line flies the mail abroad and hands it, after customs, to a post that sends it on as
  outbound mail. That post's intake ("Receive item from customer (Otb)") is in transit, not the
  line's acceptance. The line's sort centre in China names its city in capitals, read as "…".

## Numbers

Foshan Qianhe's numbers have `QH`, twelve digits and `FS`. [DHLink](../dhlink/README.md) carries
some of them on its own lines and then knows them too, so both rules are low; Foshan Qianhe's,
which knows them all, is preferred. A waybill given without its `FS` is asked for, linked and named
with it, since the tracker finds it only whole. Some have `QH` and ten digits with no ending. Rules
for any two letters and ten digits fit those too, so Foshan Qianhe's rule for them is low and
preferred. No public sample is known; the samples are made up in the shape of parcels the app tracked.

## Links

Tracking links open the tracker's `trackIndex.htm` with the number as `documentCode`, over plain
HTTP. The weekly canary takes HTTPS only, so it lists the carrier instead of probing it.

## Testing

Set `FSQH_TRACKING_NUMBER` (and `FSQH_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/fsqh`.
