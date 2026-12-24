# EC Express Courier Network

EC Express Courier Network parcels are tracked on its own tracker.

EC Express Courier Network, or EC Network after its site ecnetwork.co.uk, is a UK courier run by
EC Express Courier Network Ltd of Ilford. It sells ParcelShop, doorstep, same-day and
international deliveries.

## Numbers

Its tracker takes an order number and shows only a placeholder as an example. No public page
shows a number, so there is no rule.

## How it works

The tracking page, `ecnetwork.co.uk/order-list/<number>`, reads the order from
`backend.ecnetwork.co.uk/api/order/track/<number>`. There is no session or CAPTCHA. The adapter asks
the same address and reads the order's number, events and expected delivery. A lookup that fails to
reach the tracker or hangs gets one more try.

- HTTP 404 `{"success":false,"message":"Order not found"}` is not found.
- An order without events has no history yet.
- An order for another number, another refusal and HTTP 400 are inconclusive. A browser check is a
  challenge. HTTP 429 is a rate limit, and another HTTP answer an unavailable tracker. A 200 without
  an order, such as the backend's catch-all for a route it no longer has, is an unreadable reply.

## Notes

- An event's code comes with its reason, as `D1/NS`. The tracking page's names for the codes are
  recorded in `statuses.json` and stage them; an event is described by that name and the page's name
  for its reason, except the normal process, `NS`. The page names reason `CA` twice; it reads as a
  failed collection attempt after a collection code and as a carrier delay after any other.
- The order says how many of its events it has reached, `activeEvent`, and the page greys the rest.
  Only the reached events are read: all of them when the order says none or gives a word, as the page
  does with a word.
- Event times carry their offset; one without is an unreadable reply.
- The expected delivery is the London day of the rescheduled delivery, else of the estimated one,
  while a delivery is ahead. A collection order's date is the collection's, and is not read.
- The sender's name and the recipient's name, town, county, postcode and country are read, as the page shows them. Their contacts, the
  sender's address, the events' postcodes and additional information, the proof of delivery's images
  and the delivery location's map are not, nor is the order's note, whose author is not proven.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's
  script reads, and no rule offers EC Express Courier Network.

## Links

`ecnetwork.co.uk/order-list/<number>` opens one order, and the library reads the number from
that address.

## Testing

Set `ECN_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/ec-courier-network`. The not-found check asks an invented
number, or `ECN_UNKNOWN_NUMBER` when set.
