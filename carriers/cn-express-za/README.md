# CN Express

CN Express is a cross-border express service from China to South Africa, run by a logistics company in Shanghai. It
carries online orders, Temu's among them, to South African buyers. ParcelsApp names it CN Express Intl.

## How it works

1. `direct`: one `POST https://portal.cnexpressintl.com/api/Official_Website/getShipTrail` with `{"order_no": number}`
   as JSON, as the tracking page sends it, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- Only `code` 0 with the message 运单不存在 ("the waybill does not exist") is not found. Other refusals and malformed
  replies are errors.
- The reply names the parcel's order number and the transfer number it went to the last-mile courier under. The
  tracker answers for the transfer number too; a reply that names neither as the number asked is rejected. The transfer
  number is the onward number, unless it is the number asked: then the order number is `canonical_tracking_number`.
- Each row states the offset of its scan time, `GMT+02:00` for scans in South Africa, and the time keeps it. A row
  without one is read on the page's label, GMT +08:00.
- A scan's status and its detail are joined as its description, and its address is its place, except 接口对接 ("API
  hand-off"), which some rows carry and which names no place. The statuses are staged by `statuses.json`; a row with
  only a detail is staged by its whole wording there, else by the shared wording rules. The last-mile courier picking
  the parcel up is a step on the way, not its acceptance.

## Limitations

- The reply does not name the last-mile courier, so the onward number comes without a carrier. In South Africa it is a
  Fastway label, which detection offers Fastway for.
- No delivery estimate or weight.

## Numbers

Its tracker's example is CN and thirteen digits, and a parcel its tracker answered carried CN and twelve digits. A low
rule offers the carrier for CN and twelve or thirteen digits, and recognition asks its tracker. Twelve digits that start
with a date are also AliExpress's, which recognition asks as well. The public sample is a transfer number, D and eleven
digits, a Fastway South Africa label. The adapter takes 6 to 40 letters and digits.

## Links

`cnexpressintl.com/service-support/track?order_no=<number>` looks one number up, as the homepage's search box opens
it, and the library reads the number from that address. The address with `service_support` shows the site's 404 page,
but links written that way are still read.

The site has no contact page; its home page gives the customer-service email, phone and WhatsApp
in its footer, so the help link is the home page.

## Testing

Set `CN_EXPRESS_ZA_TRACKING_NUMBER` (and `CN_EXPRESS_ZA_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/cn-express-za`.
