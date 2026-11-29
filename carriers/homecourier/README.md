# Home Courier

Home Courier (如家国际快递, homecourier.ca), a forwarder in Richmond Hill, Ontario, ships parcels from Canada to
China. Its tracking page answers one waybill from its address, which the adapter reads.

## How it works

1. `direct`: one `GET https://homecourier.ca/tracking/?tnum={number}`. No cookie, token, captcha or account.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of the budget.

- A table whose only row is `此单号不存在` is the page's answer for a waybill it does not know, which is not found.
  A page without the table is a changed site, and a non-200 reply is a moved route.

## Notes

- The page fills its search box with the number it answers for, on a found and an unknown waybill alike, so the
  box confirms only which number was asked. The page answers the whole number only, not a part of it or a longer
  one.
- Rows are a wall clock without a zone and a status, oldest first; each row keeps its wall clock alone.
- The table's 目的地 row names the destination province and city. The adapter keeps only its country, China, and
  leaves the city out.
- `statuses.json` records each status whole. 单号已删除, a deleted waybill, is an exception.
- The page can add the China domestic leg through another request that takes the recipient's phone. The adapter
  does not make it.

## Limitations

- Old waybills drop off the tracker after some months.
- No delivery estimate, weight, service name, location, sender or recipient.

## Numbers

The sample is thirteen digits, a shape other carriers' rules take, so detection does not name Home Courier, and the
adapter answers explicit selection for any waybill of 6 to 30 letters and digits. The sample and its source are in
[`numbers.json`](numbers.json).

## Links

`homecourier.ca/tracking/?tnum={number}` opens the waybill on the tracker.

## Testing

`npm run test:carriers:live -- carriers/homecourier` tracks the public sample, or the number in
`HOMECOURIER_TRACKING_NUMBER`, and checks an invented waybill, or the one in `HOMECOURIER_UNKNOWN_NUMBER`, reads as
not found.
