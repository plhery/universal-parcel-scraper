# Foshan Qianhe

Tracks shipments of Foshan Qianhe (佛山乾和国际供应链有限公司, FSQH), a Foshan forwarder, on its
lines to the United States and Britain, and from its warehouse in the United States.

## How it works

Foshan Qianhe's own tenant of the Hualei (华磊) platform answers at
`www.fsqh.hailei2018.com:8082`, over plain HTTP, the tracker its listings on ParcelsApp,
TrackingMore and Track123 name. The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts))
with this carrier's host, clocks and status map:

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
  United States.
- The line from the US warehouse copies USPS's rows on Beijing's clock too: a scan USPS's own
  explanation dates at 12:40 pm Eastern daylight time comes at 00:40 the next day. Its rows are
  known by USPS's places, which end with the country or a ZIP code, or by naming USPS. The tracker
  copies one scan up to three times, to the second and to the minute, with and without USPS's
  explanation after an arrow: the explanation, the ZIP code and the country are cut, and the scan
  counts once.
- A record holds the delivery carrier's number in its transfer field without naming a channel:
  GOFO's on the line to the United States, USPS's on the line from the US warehouse, Royal Mail's
  on the line to Britain. Each is named only
  when its own rule claims the number whole.
- The flight row names the expected landing day, month first ("航班起飞，预计航班落地时间(11.22)");
  the adapter shows it in English with that day.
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
which knows them all, is preferred. No public sample is known; the sample is made up in the shape
of parcels the app tracked.

## Links

Tracking links open the tracker's `trackIndex.htm` with the number as `documentCode`, over plain
HTTP. The weekly canary takes HTTPS only, so it lists the carrier instead of probing it.

## Testing

Set `FSQH_TRACKING_NUMBER` (and `FSQH_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/fsqh`.
