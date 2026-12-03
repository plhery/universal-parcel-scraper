# Yihang International Logistics

Yihang International Logistics (逸航国际物流, 深圳市逸航国际物流有限公司) is a Shenzhen forwarder. Its site, sz-yihang.cn,
is served over plain HTTP only; its search opens a result page that asks the site's own lookup.

## How it works

1. `direct`: one `POST http://sz-yihang.cn/check/getguiji.aspx` with `q=<number>`, as the result page
   `res.aspx?q=<number>` sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of the budget.

## Notes

- The lookup answers a number the firm does not hold with `{"error_info":"查无此运单"}`: only that is not found. Any other
  error is inconclusive, as the page draws no row for it.
- Each row has a time and a wording. Rows are staged by the shared wording rules.
- Rows give no zone: each keeps its wall clock in `local_time`.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the result page's script draws. The live check
  covers the route and its not-found answer.
- The reply does not repeat the number in the fields the page reads, so the rows are taken as the number's. No status
  of its own, place, delivery estimate, weight or delivery carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The result page takes the number from its `q` parameter.

## Testing

Set `YIHANG_INTERNATIONAL_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/yihang-international`. The not-found check asks an invented number, or
`YIHANG_INTERNATIONAL_UNKNOWN_NUMBER` when set.
