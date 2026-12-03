# Hengxun Logistics

Hengxun Logistics (恒巽物流, 深圳市恒巽物流有限公司) is a Shenzhen forwarder founded in Guangzhou. It sends parcels
through DHL, FedEx, UPS, TNT and EMS accounts, runs a Taiwan line and an India line, and has branches in Guangzhou,
Dongguan, Yiwu, Shanghai and Xiamen. Its site, hxlog.net, tracks waybills on its own page.

## How it works

1. `direct`: one `POST http://www.hxlog.net/track/NewTrack` with `num={number}&queryType=1`, as the site's
   tracking page sends it for a waybill number, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of the budget.

## Notes

- The reply lists rows of a time and a wording. A number the firm does not hold leaves the rows empty: only that is
  not found. The reply does not repeat the number, so the rows are taken as the waybill's.
- Rows give no zone and are made at stations in several countries: each keeps its wall clock in `local_time`. No
  wording of the firm's own has been seen, so rows are staged by the shared wording rules.
- The page also asks by reference or transfer number; the adapter asks by waybill number, the page's default.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws. The live check covers
  the route and its not-found answer.
- No delivery estimate, destination, weight or delivery carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The tracking page looks numbers up in place, so no address names one and the catalog gives no tracking link. The
site is served over plain HTTP only.

## Testing

Set `HENGXUN_LOGISTICS_TRACKING_NUMBER` outside the repository for a found waybill and run
`npm run test:carriers:live -- carriers/hengxun-logistics`. The not-found check asks an invented number, or
`HENGXUN_LOGISTICS_UNKNOWN_NUMBER` when set.
