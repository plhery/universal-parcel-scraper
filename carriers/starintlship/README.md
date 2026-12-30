# StarinTlship

StarinTlship parcels use enabled universal providers. There is no dedicated adapter.

StarinTlship (starintlship.top) sells small-parcel, postal and express lines from China; its scans
start in Hong Kong. 17TRACK lists it as StarinTiship.

## Numbers

No public page shows a whole number. The parcels universal providers filed under the carrier, in
several destination countries, all had `DHHL`, eight digits and `CN`, and no other carrier uses
that prefix, so a high rule names the carrier for that shape. A letter too many or too few in the
closing `CN` is read as `CN` ([`letterSlips.ts`](../../core/detection/letterSlips.ts)).

## Why there is no adapter

The site's tracking page opened `trackIndex.htm?documentCode=` on a Hualei (华磊) tracker at
`114.132.229.173:8082`, over plain HTTP, the platform [GZYL's adapter](../gzyl/hualei.ts) reads
for other tenants. That tracker has answered HTTP 502 from its nginx front to every path, or taken
no connection at all from Europe, the Americas or Asia outside mainland China, Hong Kong included,
so no found reply has been seen to build on.

## The script

Nearly all copies universal providers relay are a script, not scans: whatever the parcel's country, each step stands
two days after the one before it, within Beijing's office hours and at no other parcel's time, down to a delivery
round and a delivery. No delivering carrier is named and no number of one is given. So only the order's registration
is kept ([`providers/shared/scripts.ts`](../../providers/shared/scripts.ts)).

A second, rarer feed is kept whole: its steps come at any hour, hours or days apart. It opens with "Shipment accepted"
and has no registration. It names the destination's network by the country's code alone ("AU Postal Area Facilities"),
so nothing hands the parcel to a delivering carrier.

## Clocks

17TRACK gives the rows wall clocks with no zone of their own and labels them `+08:00`, and they
are read so: Hualei trackers write every row on Beijing's clock, the destination's rows too
([GZYL](../gzyl/README.md)). The rows of a parcel bound for the US fell in Beijing's office hours,
those placed in the US included, one every two days with generic wording, so they read as
evening or night there. They follow that clock, not a US facility's.

## Links

StarinTlship's site opens for nobody: its host has answered every path, the home page included, with
an error page, so `portal.noOfficialPage` is `down` and no page is linked. Addresses its tracking page
wrote for sharing a search, `waybill-tracking/?action=track&tracknumbers=…`, are still read.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
