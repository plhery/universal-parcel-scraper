# SunYou

SunYou (SYPost) carries small parcels from China to Europe and usually hands them to a local post
for the last mile. This folder covers the journey up to that handoff.

## How it works

1. `direct`: one keyless GET to `https://sypost.net/queryTrack?queryTime=…&toLanguage=en_US&trackNumber={number}`,
   the endpoint behind the public search page. `queryTime` is a cache-buster. The reply is JSONP
   (`callbackName({…})`) and is unwrapped before parsing. No retry: there is no session to rebuild.
2. `serial`: when the tracker does not know a number typed as an S10 number and one more letter,
   and the S10 number's check digit holds, the same GET asks for the S10 number. SunYou's tracker
   knows a parcel to Chile under its S10 number and not with a letter after it. Its not-found leaves
   the first one standing.

## Notes

- A body that doesn't unwrap (an HTML outage or bot challenge) is a `SchemaError`, never not-found:
  a not-found would stop syncing a parcel that still exists.
- Not-found is `displayStatus: "0"` or `has !== true`. Only the record whose `orderNo` matches the
  requested number is read.
- Each shipment has two legs, `result.origin` and `result.destination`, each stamping its own
  `timeZone` (`+08:00`, then a European offset). Each scan gets its leg's offset and events are
  sorted by instant; sorting the wall-clock strings made Chinese scans look newer than later
  European ones.
- A scan without a usable offset keeps the provider's raw text. No zone is guessed (not even
  Asia/Shanghai). `core/time`'s `explicitOffsetTime` is not used because it drops values it can't
  resolve.
- Each scan's `eventCode` is kept as its provider code and gives its stage (`status.ts`).
  `displayStatus` is shipment-level, so only the newest scan falls back to it, and only when its
  code is unknown. The newest scan's code also refines the generic in-transit `displayStatus`, for
  example to customs.
- Scans with an unknown code are classified by the sync's shared wording rules.
- `trackingNumber`, when it differs from the requested number, is the last-mile reference. The
  carrier named beside it (`carrierName`, `carrierWebsite`) is reported only when the catalog knows
  it, its detection offers the reference and it serves the destination (`dstCountry`). For postal
  items SunYou names the post it exports through, such as China Post for a parcel to Japan, so no
  carrier is named for a postal number issued in another country than the destination. A name the
  catalog cannot place at the destination ("GOFO" with its American network's site, "correos" with
  Chile's) leaves it to the reference, when one carrier's rules claim it at high confidence; the
  hand-off then goes by the destination's national post where the catalog has one, else by the
  number's issuer.
- The departure's wording ends with that reference ("Carrier Tracking Number: …"). It is left
  out of the scan, since the hand-off carries it, and out of a universal provider's copy too.
- A scan's `office`, which the public page shows beside it, is its place, written as town then
  country. Offices start with the last mile, and each last-mile carrier words its own, so the
  country a scan names moves to the end and a last-mile scan without one gets the destination's. An
  office that is only a number is left out.
- `delivered_at` is the time of the newest scan when that scan is a delivery.
- Numbers are `SY` and eleven digits, `SY`, two letters and nine digits (`SYUS`, `SYGB`, `SYRM`,
  `SYAE` and others), or `SY`, three letters and eight digits. `SYMY` numbers seen in archives answer not found.
  `UG`, nine digits and `MV`, which fail the postal check digit, are SunYou's too: its tracker holds
  parcels under them. Detection suggests SunYou alone, and recognition makes the same lookup.
- Parcels to Chile carry a Correos Chile item number, `SX`, nine digits and `CL`. Detection names
  Correos Chile and lists SunYou among its `origins`, since SunYou's tracker follows such a parcel
  from China to the Correos Chile office that holds it.

## Limitations

- Scans before the last mile name no place, and the endpoint has no ETA. At most 100 scans are kept.
- Recent replies put every scan in the origin leg, the last-mile ones included.
- The recipient's name and address are read when the reply has them, or the postcode alone; the signature image is not.

## Testing

`npm run test:carriers:live -- carriers/sunyou` needs no env vars; it checks that a
synthetic number returns not-found.
