# Yayu International

Yayu International (亚宇国际) is a Chinese consolidation forwarder (集运) for Taobao shoppers. Its site, yy566.com, runs
on the goods8.cn logistics platform and defaults to Traditional Chinese. Its tracking page asks the platform's service.

## How it works

1. `direct`: one `POST https://api.goods8.cn/OrderTrackLog/GetOrderTrackLogInfo` with the number and the firm's tenant
   and shop ids, as the site's tracking page sends them, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- The ids are the platform's for the firm. The site reads them from the platform for its own address; they are fixed in
  the adapter so a lookup is one request.
- The service takes several seconds to answer, so the default budget is 30 seconds.
- A number the firm does not hold leaves the reply's list empty: only that is not found. A reply that neither succeeds
  nor carries code 200 is inconclusive, as the page reads it.
- Each row has a state, a time and a wording. The adapter keeps the wording, or the state when there is none, and
  reports the latest state as the page heads its result. Rows are staged by the shared wording rules, the state first.
- Rows give no zone: each keeps its wall clock in `local_time`. A time that states an offset also gives the instant.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws. The live check covers
  the route and its not-found answer.
- The reply does not repeat the number in the fields the page reads, so the rows are taken as the number's. No place,
  delivery estimate, weight or delivery carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The tracking page looks numbers up in place, so no address names one and the catalog gives no tracking link. The
firm's site is served over plain HTTP only.

## Testing

Set `YAYU_INTERNATIONAL_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/yayu-international`. The not-found check asks an invented number, or
`YAYU_INTERNATIONAL_UNKNOWN_NUMBER` when set.
