# Delivery Solutions of America

Delivery Solutions of America is a Carrollton, Texas courier for same-day, next-day, on-demand and scheduled
deliveries, fleet outsourcing and truckload across the United States. Its site, 4dsa.com, links its customer
portal and order tracking to `02600.cxtsoftware.net`.

## How it works

Its tracker is its tenant of CXT Software's RapidShip portal, `02600.cxtsoftware.net`, read by the shared client in
[WPX's rapidship.ts](../wpx/rapidship.ts), described in [WPX's README](../wpx/README.md):

1. `direct`: the Quick Track page's search, a POST of the number as a JSON string to
   `https://02600.cxtsoftware.net/CxtWebService/CXTWCF.svc/v2/Shipments/Summaries` with the search type `TRACKING`
   and order dates from 60 days back to tomorrow on Carrollton's clock, without a session.
2. `retry`: the same search once more after it fails to reach the tracker or hangs.

No rows is not found. A 400 with the tracker's error or several orders for the number are inconclusive,
HTTP 429 is a rate limit, and another HTTP answer an unavailable tracker. Recognition asks the same search.

## Notes

- The milestones are the portal's: an on-demand order's times ordered, picked up and delivered, or a route
  stop's times the driver arrived and completed it, labelled as the page's progress bar does and staged by the
  shared wording rules. Each time carries its instant.
- Places keep the city and state. A delivery's destination is the recipient, with its postcode, and whoever signed
  is read; a pickup stop's are the sender's. References and the number of parcels are left out.

## Limitations

- The tracker refuses a window longer than 62 days, so an order placed earlier reads as not found.
- No Delivery Solutions of America number is public. The found reply is synthetic, in the layout of WPX's tenant, and the live
  check covers the request and the not-found answer.

## Numbers

No public page shows a Delivery Solutions of America number. There is no rule: the adapter takes 4 to 30 letters,
digits and hyphens with a digit, and detection never offers the carrier. Parcels reach it by an explicit carrier or
a link to its tenant.

## Links

`02600.cxtsoftware.net/rapidship/#/track-order;trackingId=<number>` opens one order. Other couriers use the same
host, so the rule is bound to the `02600` subdomain.

## Testing

`npm run test:carriers:live -- carriers/delivery-solutions-of-america` asks for an invented number and expects not found.
`DELIVERY_SOLUTIONS_OF_AMERICA_TRACKING_NUMBER` set outside the repository also reads an order's milestones, and
`DELIVERY_SOLUTIONS_OF_AMERICA_UNKNOWN_NUMBER` replaces the invented number.
