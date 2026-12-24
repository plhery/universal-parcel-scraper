# WPX Delivery Solutions

WPX Delivery Solutions parcels are tracked on its tenant of CXT Software's RapidShip portal.

WPX Delivery Solutions is a regional courier founded in Anchorage and based in Auburn,
Washington. It runs daily pickup and delivery for businesses by air, ocean and ground across
Alaska, Washington, Oregon, Idaho, western Montana, Nevada and Hawaii. Its site is wpx.com.

## Numbers

Its tracking numbers have no published layout, and no public page shows one, so there is no rule.

## How it works

The Quick Track page posts the number as a JSON string to RapidShip's `v2/Shipments/Summaries` with the search
type `TRACKING` and a window of order dates, without a session. Other couriers run tenants of the same portal, so
the request and the parser live in [rapidship.ts](rapidship.ts), which each takes with its own host, name and clock.
The adapter asks the same for the last 60 days and tomorrow, and reads the order the reply lists: an on-demand
order's times ordered, picked up and delivered, or a route stop's (a pickup or a delivery) times the driver arrived
and completed it, with the city and state of the order's origin or destination. A lookup that fails to reach the
tracker or hangs gets one more try.

- No rows is a number the tracker does not hold in the window: not found.
- An order without any of those times has no history yet.
- A 400 with the tracker's error, several orders for the number, or rows that match the number by neither order
  number nor reference when there is more than one, are inconclusive. HTTP 429 is a rate limit, and another HTTP
  answer an unavailable tracker.

## Notes

- Each time carries its instant, so scans keep it.
- The adapter labels each milestone as the page's progress bar does, and the shared wording rules stage the
  labels. A canceled order (`CANCELED`) is an exception, as the page marks it. The delivery estimate stands until a
  delivery.
- The tracker refuses a window longer than 62 days, so an order placed earlier reads as not found.
- The page shows a reCAPTCHA, which the search does not check.
- A row that the search matched by a field it does not echo, such as a parcel barcode, is taken when it is the only
  row.
- A delivery's destination is the recipient, with its postcode, and whoever signed is read; a pickup stop's are the
  sender's. References and the number of parcels are left out.
- No public number is known, so the found reply is synthetic, in the layout the page's script reads, and no rule
  offers WPX.

## Links

`01000.cxtsoftware.net/rapidship/#/track-order;trackingId=<number>` opens one parcel. Other
companies use the same host, so the rule is bound to WPX's `01000` subdomain. A browser's first visit
to a RapidShip portal reloads it once and shows an empty home page; the link opens the parcel from
the next visit on.

## Testing

Set `WPX_TRACKING_NUMBER` outside the repository for a found order and run
`npm run test:carriers:live -- carriers/wpx`. The not-found check asks an invented number, or
`WPX_UNKNOWN_NUMBER` when set.
