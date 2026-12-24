# Hot Shot Final Mile

Hot Shot Final Mile is a Texas courier and final-mile carrier, with on-demand courier work, final-mile delivery
and warehousing in Houston, Dallas, Austin and San Antonio. Its site, hotshotfinalmile.com, sends its courier
customers to a tenant per market: `00090.cxtsoftware.net` for Houston, `01100.cxtsoftware.net` for Dallas and
`01350.cxtsoftware.net` for Austin and San Antonio.

## How it works

Its trackers are its three tenants of CXT Software's RapidShip portal, read by the shared client in
[WPX's rapidship.ts](../wpx/rapidship.ts), described in [WPX's README](../wpx/README.md). A number does not say
its market, so each lookup asks all three:

1. `direct`: the Quick Track page's search on each tenant at once, a POST of the number as a JSON string to
   `CxtWebService/CXTWCF.svc/v2/Shipments/Summaries` with the search type `TRACKING` and order dates from 60 days
   back to tomorrow on Texas' clock, without a session.
2. `retry`: the same searches once more after one fails to reach its tenant or hangs.

The order the one tenant holding it gives is the answer, even when another tenant cannot be read. With no
order, not found needs every tenant to answer no rows: otherwise the first other failure stands, since the
tenant that failed may hold the order. An order on two tenants, a 400 with the tracker's error or several orders
for the number are inconclusive, and HTTP 429 is a rate limit. Recognition asks the same searches.

## Notes

- The milestones are the portal's: an on-demand order's times ordered, picked up and delivered, or a route
  stop's times the driver arrived and completed it, labelled as the page's progress bar does and staged by the
  shared wording rules. Each time carries its instant.
- Places keep the city and state. A delivery's destination is the recipient, with its postcode, and whoever signed
  is read; a pickup stop's are the sender's. References and the number of parcels are left out.

## Limitations

- The tracker refuses a window longer than 62 days, so an order placed earlier reads as not found.
- Each market's tenant numbers its orders on its own, so the same number can name orders on two tenants; that
  answer is inconclusive.
- No Hot Shot Final Mile number is public. The found reply is synthetic, in the layout of WPX's tenant, and the live
  check covers the requests and the not-found answer.

## Numbers

No public page shows a Hot Shot Final Mile number. There is no rule: the adapter takes 4 to 30 letters, digits and
hyphens with a digit, and detection never offers the carrier. Parcels reach it by an explicit carrier or a link to
one of its tenants.

## Links

`<tenant>.cxtsoftware.net/rapidship/#/track-order;trackingId=<number>` opens one order on that tenant, so links
from `00090`, `01100` and `01350` are read. Other couriers use the same host, so the rule is bound to those
subdomains. The catalog opens hotshotfinalmile.com instead of an order, since no one tenant shows every market's
orders.

## Testing

`npm run test:carriers:live -- carriers/hot-shot-final-mile` asks for an invented number and expects not found.
`HOT_SHOT_FINAL_MILE_TRACKING_NUMBER` set outside the repository also reads an order's milestones, and
`HOT_SHOT_FINAL_MILE_UNKNOWN_NUMBER` replaces the invented number.
