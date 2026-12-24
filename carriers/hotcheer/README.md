# Hotcheer International Freight

Hotcheer International Freight (昊琪运通, 深圳市昊琪运通国际货运代理有限公司) is a Shenzhen forwarder. Its tracker is its
tenant of the qzlinks TMS at hotcheer.qzlinks.com.

## How it works

1. `direct`: one `POST https://hotcheer.qzlinks.com/tms/api/getTrackInfo` with `{"trackNumbers": "<number>"}`, as the
   tracking page sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the system or hangs. The first gets half of the budget.

## Notes

- The tracker answers each number asked with an entry headed by that number. An entry with the number alone is not
  found; a reply that fails or has no entry for the number asked is inconclusive.
- An entry the system holds names its order and its onward number. The adapter reads the entry's own rows, or, as the
  page does, the rows of the onward parcel that carries the entry's onward number. An order with no row yet is listed
  without a history.
- The page labels the entry's onward number (转单号), the recipient's country (收件国家) and postcode (收件邮编), which
  are read; the postcode is all it gives of the address. It doesn't name the onward carrier.
- Places drop four- to six-digit runs, which are postcodes. Rows are staged by the shared wording rules.
- Rows give no zone: each keeps its wall clock in `local_time`.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws. The live check covers
  the route and its not-found answer.
- The order number, the numbers of other onward parcels, the reference and the piece count are not kept. No delivery
  estimate or weight.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Testing

Set `HOTCHEER_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/hotcheer`. The not-found check asks an invented number, or
`HOTCHEER_UNKNOWN_NUMBER` when set.
