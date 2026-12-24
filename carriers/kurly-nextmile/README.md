# Kurly Next Mile

Kurly Next Mile (컬리넥스트마일) is Kurly's logistics company in Seoul. It runs Market Kurly's
overnight dawn deliveries and carries parcels and chilled goods for other shippers.

## How it works

1. `direct`: one `GET https://dos-app-api.kurly.com/la-tms/tracker/nextmile/{number}`, as the tracking page sends it,
   with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- The service answers `{error_code, error_message, data}`. A number it does not hold leaves `data` null with
  `error_code` 0: only that is not found. Another `error_code` is inconclusive; any status but 200 is the route failing.
- The page lights one of four steps by the waybill's `level`: pickup, arrival at a transfer centre, out for delivery
  and delivered. The adapter takes the parcel's stage from that level, and from the rows when the level is not one of
  the four. A row worded as a step takes the step's stage; other rows take the shared wording rules, which stage no
  Korean wording.
- The page lists the rows oldest first and shows each row's time without a zone. A time with an offset is an instant;
  one without keeps its wall clock in `local_time`.
- The page's example rows put the delivery driver's name in the place column: it is the courier's name, not a
  place. A delivered row's remark, which the page does not show, is the delivery's note. The destination office is
  not read.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws. The live check covers
  the route and its not-found answer.
- The tracker keeps three months of history. No delivery estimate or weight.

## Numbers

The tracker takes up to two waybill numbers. Its form asks for them without hyphens, while the links Kurly sends carry
them with hyphens; the adapter sends the number as written, in upper case. No public page shows a waybill the tracker
still holds, so there is no rule and detection never offers the carrier: parcels reach it by an explicit carrier or a
universal provider's carrier name. The adapter takes 8 to 40 letters, digits and hyphens.

## Links

`https://www.kurlynextmile.com/information/invoice?invoice_no=<number>` opens the tracking page, which reads the number
from its `invoice_no` parameter and looks it up on load.

## Testing

Set `KURLY_NEXTMILE_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/kurly-nextmile`. The not-found check asks an invented number, or
`KURLY_NEXTMILE_UNKNOWN_NUMBER` when set.
