# Pearl Transportation & Logistics

Pearl Transportation & Logistics is a Los Angeles courier for same-day delivery, trucking, air freight and
first- and final-mile service for medical, military, entertainment and manufacturing customers in the western
United States. Its site, pearltrans.com, links its customer login to `pearltrans.cxtsoftware.net`, whose logo is
Pearl Transportation's.

## How it works

Its tracker is its tenant of CXT Software's RapidShip portal, `pearltrans.cxtsoftware.net`, read by the shared client in
[WPX's rapidship.ts](../wpx/rapidship.ts), described in [WPX's README](../wpx/README.md):

1. `direct`: the Quick Track page's search, a POST of the number as a JSON string to
   `https://pearltrans.cxtsoftware.net/CxtWebService/CXTWCF.svc/v2/Shipments/Summaries` with the search type `TRACKING`
   and order dates from 60 days back to tomorrow on Los Angeles' clock, without a session.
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
- No Pearl Transportation & Logistics number is public. The found reply is synthetic, in the layout of WPX's tenant, and the live
  check covers the request and the not-found answer.

## Numbers

No public page shows a Pearl Transportation & Logistics number. There is no rule: the adapter takes 4 to 30
letters, digits and hyphens with a digit, and detection never offers the carrier. Parcels reach it by an explicit
carrier or a link to its tenant.

## Links

`pearltrans.cxtsoftware.net/rapidship/#/track-order;trackingId=<number>` opens one order. Other couriers use the same
host, so the rule is bound to the `pearltrans` subdomain.

## Testing

`npm run test:carriers:live -- carriers/pearl-transportation` asks for an invented number and expects not found.
`PEARL_TRANSPORTATION_TRACKING_NUMBER` set outside the repository also reads an order's milestones, and
`PEARL_TRANSPORTATION_UNKNOWN_NUMBER` replaces the invented number.
