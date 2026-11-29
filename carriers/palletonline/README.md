# PalletOnline

PalletOnline, a division of Browns Distribution Services of Stoke-on-Trent, books pallets online
and moves them on the Palletline network from its own depot. Tracked by order ID through its
tracker and the order page it opens.

## How it works

1. `direct`: `GET https://palletonline.co.uk/track?tn={order ID}`, the tracker's form as a
   visitor sends it. It answers with a redirect: to the order's page,
   `/track-order-details?ref={booking}`, or back to the form with `errors=invalid_reference` for
   an ID it does not have. The adapter then reads the order page with a second `GET`. Neither
   needs a cookie, a login or a CAPTCHA.
2. `retry`: one more try after a lookup that fails to connect or hangs. The first try gets half
   of the budget, and both requests share it.

- A redirect anywhere else, back to the form for another reason, or a page in place of the
  redirect is inconclusive or a changed site. A 404 or a 410 is an unavailable page, and a block
  page or a browser check is a challenge.
- The order page must name the order ID asked; a booking that opens another order is
  inconclusive.

## Notes

- The order page shows the order ID and its service, a headline with a progress rail (Booked,
  Collected, In transit, Out for delivery, Delivered), the scans by day, newest first, and a
  shipment card with the service, the collection and delivery days, the delivery town, the
  pallets and the weight.
- Each scan has a title, a sentence that explains it and a 12-hour time under its day. The title
  is read. No clock names its zone: clocks are read as wall clocks in `local_time`, and the
  library dates them on UK time. The scans keep the page's order, which within a day is not
  always the clocks'.
- The headline or the rail settles a delivery. Otherwise the newest staged scan leads, and the
  rail stands in for an order without scans. The delivery town is the delivery scan's place.

## Limitations

- The proof of delivery and the delivery address wait for the delivery postcode and are not
  read. No estimate, sender or recipient, and no scan has a place but the delivery's.
- A truckload order, whose ID starts with F, travels on one vehicle without scans, as the
  tracker's page says.
- An order ID reaches the adapter when it is filed under PalletOnline or opened from a
  PalletOnline link: preflight does not ask it.

## Numbers

Its help page says an order ID is a letter for the service followed by digits. The adapter takes
a letter and six to ten digits. A letter and eight digits is also DTDC's waybill shape, so there
is no rule.

## Links

`palletonline.co.uk/track?tn=<order ID>` opens one order, and the library reads the order ID
from `tn`.

## Testing

`npm run test:carriers:live -- carriers/palletonline`, with `PALLETONLINE_TRACKING_NUMBER` and
optionally `PALLETONLINE_UNKNOWN_NUMBER` set outside the repository.
