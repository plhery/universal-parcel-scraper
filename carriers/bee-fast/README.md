# BeeFast

BeeFast is an Australian transport, warehousing and distribution company with depots in Sydney, Melbourne, Brisbane,
Adelaide and Perth. Its sister brand TE Express uses the same tracking system. Its site is beefast.com.au.

## How it works

1. `direct`: one `POST https://app.teexpress.com.au/api/v1/612d907c1c2a5` with `{"order_no": reference}` and the header
   `lang: en`, as the site's tracking page sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- The service answers code 1 with the consignment. Code 0 with "Not valid order number" answers every reference it
  does not hold, whatever its shape: only that is not found. Any other answer, such as code -900 for an empty
  reference, is inconclusive.
- Rows and the consignment carry the page's status codes. The adapter names and stages them as the page names them
  (statuses.json), puts the origin area beside the depot rows and the destination area beside the arrival and the
  delivery, as the page does, and calls a code 23 row with a problem type a delivery exception.
- The page heads each consignment with its reference: the adapter reads the one that names the reference asked.
- Rows give no zone and the depots span three: each keeps its wall clock in `local_time`, unless one states an offset.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws. The live check covers
  the route and its not-found answer.
- The destination area and the name beside the recipient's signature are read. Street addresses, which the page does
  not show, postcodes, item counts, signature images and delivery photos are not. No delivery estimate or weight.

## Numbers

Its tracking page asks for a BeeFast reference. The page's example, two letters and six digits, is made up and no
public reference is known, so there is no rule and detection never offers the carrier: parcels reach it by an explicit
carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The tracking page looks references up in place, so no address names one.

## Testing

Set `BEE_FAST_TRACKING_NUMBER` outside the repository for a found consignment and run
`npm run test:carriers:live -- carriers/bee-fast`. The not-found check asks an invented reference, or
`BEE_FAST_UNKNOWN_NUMBER` when set.
