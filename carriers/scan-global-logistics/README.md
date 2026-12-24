# Scan Global Logistics

Scan Global Logistics is a Danish freight forwarder with offices in Europe, the Americas and
Asia-Pacific, for air, sea and road freight. The adapter tracks a booking on its public tracker at
`tracking.scangl.com`.

## How it works

1. `direct`: one `GET https://tracking-api.scangl.com/api/bookings?searchText={number}&pageNumber=1&pageSize=10`,
   the search the tracker's page makes, with no key, cookie or CAPTCHA.
2. `retry`: the same again when the request fails to reach the service or hangs. The first attempt gets half of the
   budget.

## Notes

- The search lists every booking whose shipment, house or master number contains the text. The adapter reads the one
  booking whose shipment or house number is the number, as the page opens it; any other list is inconclusive. An empty
  list is not found. A search the service refuses, too short or in too many bookings, is inconclusive.
- Each milestone has a UTC clock and a local clock the service writes with a zero offset. The adapter keeps the
  instant and states it at the offset the two clocks differ by, or in UTC when they differ by no whole offset. A
  milestone without an actual UTC clock is planned and left out.
- The page draws one row for a name, place and instant, whichever containers share it; the adapter does the same.
- Milestone names are the service's own. The booking, the transport order and the empty container sent to the shipper
  come before the cargo, and a gate-in at the origin terminal hands it over; the shared wording rules stage the rest.

## Limitations

- No public booking is known: the found reply is synthetic, in the layout the page's script reads. The live check
  covers the route and its not-found answer.
- The tracker follows bookings and containers, not parcels: its rows are freight milestones at terminals, ports and
  airports.
- The booking's ETA is its arrival at the destination port or airport, not a delivery estimate, and is not read. Nor
  are its packages, volume, containers, vessel or flight, related numbers and the page's status word.
- TranStatus, a second tracker for air and sea waybills, container numbers and references, is not asked.

## Numbers

No public page shows a booking number, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

`tracking.scangl.com/<booking number>` searches the number and opens the booking when it is the only one listed; the
tracking box on the site builds the same link.

## Testing

Set `SCAN_GLOBAL_LOGISTICS_TRACKING_NUMBER` outside the repository for a found booking and run
`npm run test:carriers:live -- carriers/scan-global-logistics`. The not-found check asks an invented number, or
`SCAN_GLOBAL_LOGISTICS_UNKNOWN_NUMBER` when set.
