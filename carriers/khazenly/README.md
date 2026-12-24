# Khazenly

Khazenly is an Egyptian fulfilment and delivery company for online shops. Recipients follow its order numbers on its
own tracking page, track.khazenly.com.

## How it works

1. `direct`: one `GET https://tracking-api.khazenly.com/api/v1/tracking/?referenceNumber={number}`, as the tracking
   page sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- The service answers an order with HTTP 200. It answers HTTP 500 with the JSON string "Request failed with status
  code 404" for a number it does not hold and "Invalid reference number" for one it cannot read: only those two are
  not found. Any other HTTP 500 is a failure.
- The order must carry the number asked.
- The page lists the order's statuses newest first and shows "Contact Success Manager", a step for Khazenly's support,
  as "Order In Progress"; the adapter does the same. It stages the statuses the page translates as statuses.json
  records, with returns reaching the warehouse as `returned`. Refund, cash collection and support steps move nothing.
- Rows carry an instant in UTC.

## Limitations

- No place, delivery estimate or weight. The shop of an order that is no return is its sender. The shop's order
  number and the rows' notes are not read, nor the courier's name and phone, which the page can show and no reply
  seen holds.

## Numbers

Numbers are KH, the shop's code and digits, with hyphens, as the public sample in `numbers.json`. The service needs the
hyphens: the adapter puts them back on a number given without them, taking the shop code as letters. There is no rule
yet, so detection never offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier
name.

## Links

`track.khazenly.com/?referenceNumber=<number>` looks one order up (`&lang=en` or `&lang=ar` picks the language), and the
library reads the number from that address.

## Testing

Set `KHAZENLY_TRACKING_NUMBER` outside the repository for a found order (the public sample in `numbers.json` serves)
and run `npm run test:carriers:live -- carriers/khazenly`. The not-found check asks an invented number, or
`KHAZENLY_UNKNOWN_NUMBER` when set.
