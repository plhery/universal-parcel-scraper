# Spaceship

Spaceship is a Hong Kong shipping platform for online shops. It sells its own service, Spaceship Air, whose
parcels a local carrier delivers, and the labels of others such as DHL Express, UPS and Hongkong Post. Its
tracking page opens any of them.

## How it works

1. `direct`: one `GET https://pro-api.spaceshipapp.com/v1/shipment-tracking/<number>`, the request the tracking
   page makes. It needs no cookie, token, CAPTCHA or browser.
2. `retry`: the request once more when it fails to reach the service or hangs. The first try gets half of
   the budget.

- A shipment has two numbers: `ssid`, Spaceship's id for it, and `trackingNumber`, that of the carrier it was
  booked with. Spaceship Air's are `SS` and thirteen digits. The service answers for either, and the adapter
  refuses an answer that names neither as the one asked.
- An unknown number is HTTP 404 with `ERR_PRO_API_NOT_FOUND`. Any other 404 is a moved route.
- Recognition makes the same request.

## Notes

- **The delivering carrier.** `tracking.lastMile` names the carrier that delivers a Spaceship Air parcel and
  its number there. A scan can say so in its sentence instead, `Last mile tracking number: …`, which the
  adapter takes out of the wording. For a label of another carrier, that carrier and its number are the
  hand-off. A name several networks share, such as Gofo, leaves the number alone to tell the carrier.
- **Asked by the shipment id**, a Spaceship Air parcel gives its tracking number as `canonical_tracking_number`.
- **Stages** follow the scan's sub-tag, which the [API documentation](https://spaceshipapp.readme.io/reference/trackings_get)
  lists. `in_transit.on_the_way` is the catch-all for movements, so it yields to wording that tells of a
  customs hold or a pickup point. `pending` and `expired` sub-tags are about the feed, not the parcel, and
  move nothing.
- **Clocks** carry the offset of the place, except where the carrier gives none: those stay local times. The
  reply lists its scans oldest first, and keeps that order when one of them has no offset.
- **A cancelled label** reads as an exception with the page's word for it, which the page shows in place of
  the scans.
- The seller's order reference and the contact details on the page are left out. The shop's name is kept when
  the seller put it on the page.

## Limitations

- Until a carrier scans the parcel, only the booking of the label shows.
- The page has no search form: only a link with the number opens a shipment.

## Numbers

`SS` and thirteen digits, or `SSHK` and eight or nine digits for a shipment id, belong to no other carrier in
the catalog. The adapter also sends another carrier's number when a reader names Spaceship, as the seller's
link may carry it.

## Testing

`npm run test:carriers:live -- carriers/spaceship`, with `SPACESHIP_TRACKING_NUMBER` and optionally
`SPACESHIP_UNKNOWN_NUMBER`.
