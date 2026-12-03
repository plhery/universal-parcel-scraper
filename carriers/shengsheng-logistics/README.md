# Shengsheng Logistics

Shengsheng Logistics (生生物流, 上海生生物流有限公司) is a Shanghai forwarder. The tracking box on its site, ashsh.cn,
asks the firm's order system.

## How it works

1. `direct`: one `POST https://oms.ashsh.com.cn/index.php?r=api/logisticscomapi/waybill-number-search` with
   `WaybillNumber=<number>&Type=ashsh`, as the site's tracking box sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the system or hangs. The first gets half of the budget.

## Notes

- `Type` names the firm on its order system; it is the same for every visitor.
- The system answers a number it does not hold with code 1002 and `未找到该运单号！`: only that is not found. Any other
  code but 200 is inconclusive, as the page shows its message and draws nothing.
- A found reply lists each waybill under its number; only the waybill named with the number asked is read. A waybill
  with no row yet is listed without a history.
- Each row has a state, a time and a wording. The adapter keeps the wording, or the state when there is none, and
  reports the latest state as the page heads the waybill. Rows are staged by the shared wording rules, the state first.
- Rows give no zone: each keeps its wall clock in `local_time`.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws. The live check covers
  the route and its not-found answer.
- No place, delivery estimate, weight or delivery carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The tracking box looks numbers up in place, so no address names one and the catalog gives no tracking link.

## Testing

Set `SHENGSHENG_LOGISTICS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/shengsheng-logistics`. The not-found check asks an invented number, or
`SHENGSHENG_LOGISTICS_UNKNOWN_NUMBER` when set.
