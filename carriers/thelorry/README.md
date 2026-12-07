# TheLorry

TheLorry parcels use enabled universal providers. There is no dedicated adapter.

TheLorry is a Malaysian lorry-hire and moving platform whose Bulky Express service delivers bulky
parcels for Shopee and Lazada sellers. It also operates in Singapore and Indonesia. Its site is
thelorry.com.

## Numbers

`thelorry-1` suggests `TLZ` and seven digits at low confidence, the layout its tracker shows as
its input example; no public parcel number is known. Australia Post's ten-character consignment
rule shares the shape. A lorry booking's number, `MY`, the year and month and six digits, is kept
quarantined: the bookings tracker answers it, but it is a vehicle hire rather than a parcel.

## Why there is no adapter

Both trackers ask `GET https://scs.thelorry.com/api/tracking/{number}` without a session. The parcel
page draws the reply's `data`: its `milestone` steps and its `timelines` rows (`datetime`, `name`,
`status`); the bookings tracker reads HTTP 404 as an unknown number. That host accepts no connection,
from Malaysian networks either, while the tracking pages answer, so no reply can be read.

## Links

Both trackers open a parcel number from their path.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
