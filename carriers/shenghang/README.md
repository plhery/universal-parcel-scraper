# Shenghang International Logistics

Shenghang International Logistics (盛航国际物流), run by Guangzhou Shenghang Freight Agent, gathers online
orders in China and ships them on to Malaysia and Singapore. Its site is shenghanggj.com.

## How it works

1. `direct`: one `GET https://www.shenghanggj.com/ordertrackingapi?s=json&order_tracking_search={number}`, as the
   site's consolidation query loads it for each number, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

The site is a jiyun.info OpenCart store like Tian Yun's, so the reply is read by Tian Yun's shared order tracking
reader, [`orderTracking.ts`](../tian-yun/orderTracking.ts).

## Notes

- A number the firm does not hold leaves the reply's `data` empty: only that is not found. The reply does not name
  the number, so the request alone binds it.
- The rows are read as the page's script reads them: each keeps its date and time as a wall clock in `local_time`,
  its place and its wording, staged by the shared wording rules. The reply's telephone is not kept.

## Limitations

- No Shenghang parcel has been seen found: the found reply is read as the query page's script draws it. The live
  check covers the route and its not-found answer.
- No delivery estimate or weight.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels reach
it by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and
hyphens.

## Links

Tracking links carry the number as `order_tracking_search` on its `checkexpress` page when `act` is `cx`; the page
renders the number's tab and loads the same reply.

## Testing

Set `SHENGHANG_TRACKING_NUMBER` (and `SHENGHANG_UNKNOWN_NUMBER` for the not-found answer) outside the repository and
run `npm run test:carriers:live -- carriers/shenghang`.
