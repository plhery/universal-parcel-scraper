# Tian Yun Logistic

Tian Yun Logistic (天运) is a Malaysian forwarder that carries goods from China to Malaysia by air, sea and land. Its
site is tianyun.com.my.

## How it works

1. `direct`: one `GET https://tianyun.com.my/index.php?route=information/order_tracking/json&order_tracking_search={number}`,
   as the site's order tracking page loads it for each number, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

The reader, [`orderTracking.ts`](orderTracking.ts), serves every jiyun.info OpenCart store with its own lookup route;
Shenghang International Logistics uses it too.

## Notes

- A number the firm does not hold leaves the reply's `data` empty: only that is not found. The reply does not name
  the number, so the request alone binds it.
- The rows are read as the page reads them: each keeps its date and time as a wall clock in `local_time`, its place
  and its wording. The row's `unix_time` is not used: the page only compares it with the time of the visit.
- The reply's telephone and the delivery photo are not kept.

## Limitations

- No Tian Yun parcel has been seen found: the found reply is read as the tracking page reads it, and rows are staged
  by the shared wording rules. The live check covers the route and its not-found answer.
- No delivery estimate or weight.

## Numbers

No public page shows a Tian Yun number, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The catalog links to the page's own search, which renders the number's tab and loads the same reply.

## Testing

Set `TIAN_YUN_TRACKING_NUMBER` (and `TIAN_YUN_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/tian-yun`.
