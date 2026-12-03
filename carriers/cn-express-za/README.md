# CN Express

CN Express is a cross-border express service from China to South Africa, run by a logistics company in Shanghai. It
carries online orders, Temu's among them, to South African buyers. ParcelsApp names it CN Express Intl.

## How it works

1. `direct`: one `POST https://portal.cnexpressintl.com/api/Official_Website/getShipTrail` with `{"order_no": number}`
   as JSON, as the tracking page sends it, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- Only `code` 0 with the message 运单不存在 ("the waybill does not exist") is not found. Other refusals and malformed
  replies are errors. A reply that names another number than the one asked is rejected.
- The page shows every scan time under one label, GMT +08:00, so each scan's time carries that offset.
- A scan's status and its detail are joined as its description, and its address is its place. The rows are staged
  by the shared wording rules.

## Limitations

- No CN Express parcel has been seen found: the found reply is read as the tracking page's script draws it. The live
  check covers the route and its not-found answer.
- The reply's partner number is not read, since the page does not show which partner holds it.
- No delivery estimate or weight.

## Numbers

Its tracker's example is CN and thirteen digits. No public page shows a CN Express number, so there is no rule and
detection never offers the carrier. The adapter takes 6 to 40 letters and digits.

## Links

`cnexpressintl.com/service-support/track?order_no=<number>` looks one number up, as the homepage's search box opens
it, and the library reads the number from that address. The address with `service_support` shows the site's 404 page,
but links written that way are still read.

## Testing

Set `CN_EXPRESS_ZA_TRACKING_NUMBER` (and `CN_EXPRESS_ZA_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/cn-express-za`.
