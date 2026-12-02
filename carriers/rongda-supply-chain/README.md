# Rongda Supply Chain

Rongda Supply Chain (荣达（义乌）供应链管理有限公司) is a Yiwu forwarder carrying parcels to Europe and the United
Kingdom. Its site is rongdasupply.com.cn, whose tracking page is `www.rongdasupply.com.cn/query.html`.

## How it works

1. `direct`: one `GET https://www.rongdasupply.com.cn/do-query.php?id={number}`, the request the tracking page makes,
   with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- Status 0 with 找不到运单 is the answer for a number the firm does not hold. Any other refusal is an unfinished lookup.
- Only a shipment whose own or onward number is the one asked is read; a reply for another is refused.
- Traces are read newest first, each with its text and place. Their times are Unix seconds, kept as instants. The
  shipment's status (已下单, 已收货, 转运中, 已签收, 退件, 已取消) stages the parcel when no trace's wording does. The
  onward carrier and its number are kept. A shipment with no trace yet is listed without a history.

## Limitations

- No Rongda parcel has been seen found under a public number: the found reply is read as the tracking page reads it,
  and traces are staged by the shared wording rules. The live check covers the route and its not-found answer.
- No delivery estimate or weight. The page takes the number from a form, so the catalog has no tracking link.

## Numbers

No public page shows a Rongda number, so there is no rule and detection never offers the carrier: parcels reach it by
an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Testing

Set `RONGDA_SUPPLY_CHAIN_TRACKING_NUMBER` (and `RONGDA_SUPPLY_CHAIN_UNKNOWN_NUMBER` for the not-found answer) outside
the repository and run `npm run test:carriers:live -- carriers/rongda-supply-chain`.
