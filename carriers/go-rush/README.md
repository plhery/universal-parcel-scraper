# Go Rush

Go Rush parcels are tracked on the service behind the tracking box of its home page.

Go Rush, also Go Rush Express, is based in Bandar Seri Begawan. It delivers parcels and runs errands
across Brunei, and sends parcels abroad. Its site is gorushbn.com.

## Numbers

The example in its tracking box reads GR and nine digits, but it is made up and no public number is
known, so there is no rule.

## How it works

The tracking box asks `api/orders/track/<number>` without a session, and the adapter does the same. A number
the service does not hold gets HTTP 404 with an error saying no order was found: not found. A found number gets
its tracking number and history rows, each with a status, a reason and the instant it was written.

- Like the page, the adapter keeps only the statuses the page shows, shows a row with a reason but no status
  as Failed, leaves out the internal notes that say a record was updated, and stops at the delivery.
- The reply holds the order's other fields, such as the recipient's. The adapter never reads them.

## Notes

- Rows carry instants, which the page shows in Brunei time.
- Return to Warehouse, after a delivery round, keeps the stage before it: the parcel is neither returning to
  the sender nor out again.
- No public number finds a parcel, so the found reply is synthetic, in the layout the page's script draws.

## Links

The tracking box looks numbers up in place, so there are no tracking links.

## Testing

Set `GO_RUSH_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/go-rush`. The not-found check asks an invented number, or
`GO_RUSH_UNKNOWN_NUMBER` when set.
