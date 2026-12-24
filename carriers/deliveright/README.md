# Deliveright

Deliveright Logistics, Inc., in Lexington, North Carolina, delivers furniture and other large items
to homes in the United States with white-glove service for retailers, booked on its own platform,
Grasshopper. Its site is deliveright.com.

## Numbers

Its tracker takes a tracking id alone, or an order or purchase order number with the customer's last
name. Its older order ids were eleven digits, a shape that many carriers' rules read, Old Dominion's
among them. No public id has shown a found reply, so there is no rule. The adapter takes a tracking
id, 4 to 64 letters, digits, hyphens and underscores with a digit, in its own case.

## How it works

1. `direct`: one GET, as the tracking page at `https://app.deliveright.com/gh-lite/tracking/{id}`
   sends it, with no sign-in, cookie or CAPTCHA: the id as `order_tracking_id` to
   `https://app.deliveright.com/api/track`.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The reply is the order under `data`: its tracking id, a status code, its tracking items and its
delivery. An id the tracker does not hold gets HTTP 404 with a JSON error; a 404 page is a moved
service. An order naming another tracking id is inconclusive.

The reply layout comes from the fields the tracking page's script reads: no public id has shown a
found reply, so the parser has been checked against synthetic replies only.

## Notes

- A tracking item is an event type code and a time. The page shows the types its script marks
  public, by the names it gives them, and hides the rest; so does the adapter. Item events repeat for
  each piece of the order and are read once.
- `statuses.json` records the page's names and a stage for the order status codes (`status:<n>`)
  and the public event types (`event:<n>`). Notices, appointments, charges and office steps have no
  stage.
- The order's status leads. When its code has no stage, the newest staged event does.
- The scheduled delivery day is the estimate, and on the delivery round the estimated arrival, until
  the order reaches a status the page reads as finished.
- The retailer is the sender, and the customer's name and address are the recipient's. The driver's
  name is read from the delivery round on. E-mails, phones, photos, the retailer's address, references
  and the line items are not read.

## Links

Tracking links carry the tracking id in the path after `/gh-lite/tracking/` on app.deliveright.com.

## Testing

Set `DELIVERIGHT_TRACKING_NUMBER` (and `DELIVERIGHT_UNKNOWN_NUMBER` for the not-found answer) outside
the repository and run `npm run test:carriers:live -- carriers/deliveright`.
