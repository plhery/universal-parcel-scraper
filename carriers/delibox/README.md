# Delibox

Delibox delivers parcels in South Korea. Select Delibox explicitly and enter the
waybill number from the shop's shipment notice.

## Retrieval

The [public tracking popup](https://www.dbox.co.kr/delivery.php) reads a waybill from
`laasInvcNo` and renders a dated scan table. The waybill must match the number in the
result's shipment details. The popup uses the same alert for an unknown waybill, an
expired one and a lookup error, so the adapter reports that reply as inconclusive.

The scan table gives wall clocks without a zone, so the adapter keeps them as local times
and orders the scans by them. It reads locations shown in brackets before scan notes. The
progress graphic also shows milestones the parcel has yet to reach, so the status comes from
the dated scan rows. Their worker column names the courier on the round's and the delivery's
scans; the depots' workers and scanners, and the delivery photo, are left out.

## Testing

`DELIBOX_TRACKING_NUMBER=… DELIBOX_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/delibox`
