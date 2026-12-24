# Kawan Hantar

Kawan Hantar is a Malaysian courier for on-demand, same-day, next-day and scheduled deliveries. It
runs on Delyva, a Malaysian delivery platform whose couriers each get a tenant at
`<code>.delyva.app`; Kawan Hantar's tenant is `kawanhantar.delyva.app`, whose customer tracker
takes the consignment number.

## How it works

1. `direct`: posts the number to `api.delyva.app/v1.0/order/track` with Kawan Hantar's Delyva
   company id, as the tenant's tracker page does. `{"data": false}` is not found.
2. `retry`: a read that fails to reach the service, or hangs, is sent once more.

The request, the parser and the status codes are Delyva's, shared with
[BabyXpress](../babyxpress/README.md); this carrier gives only its tenant's company id, read from
`companyInfo.id` in the payload of `https://kawanhantar.delyva.app/customer/track`. The reply must
name the number asked and the tenant's company.

## Notes

- Scans keep the instant the platform wrote them, in UTC.
- The branch a scan names becomes its place; the map's coordinates, the origin and the courier's own
  notes stay behind. The destination gives the town and the country.
- The staff the tracker names are read as the courier once the parcel is on its round.
- The tracker link is the tenant's page with `trackingNo` in its query, which it looks up on
  opening.

## Limitations

- No live sample is known, so the found reply is read in the layout BabyXpress's tenant gives and
  the status map holds only the platform's legend.
- No delivery estimate, and the proof of delivery asks for the recipient's phone digits.

## Numbers

No public page shows a Kawan Hantar consignment number, so there is no detection rule and the
corpus holds no sample. Parcels reach the carrier by choosing it or by its tracking link.

## Testing

`npm run test:carriers:live -- carriers/kawan-hantar`

The live test checks that an invented number reads as not found, or the one in
`KAWAN_HANTAR_UNKNOWN_NUMBER`; `KAWAN_HANTAR_TRACKING_NUMBER`, set outside Git, tracks a
consignment.
