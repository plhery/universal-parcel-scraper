# Anyu Yuntong International Logistics

Anyu Yuntong International Logistics (安宇运通, 深圳市安宇运通国际物流有限公司) is a Shenzhen forwarder for the Middle
East. The tracking page on its site, www.ayyt56.com/trank.html, asks a lookup on a bare address.

## How it works

1. `direct`: one `GET http://106.13.216.234:5553/api/track/GetTrackDetailByP?tracking_number=<number>&token=<token>`,
   as the tracking page's script sends it, with no cookie or CAPTCHA.
2. `retry`: one more request when the first fails to reach the lookup or hangs. The first gets half of the budget.

## Notes

- The token is written in the page's script and is the same for every visitor.
- The site and the lookup are served over plain HTTP only.
- The lookup answers a number it does not hold with code 0 and `未查询到此单号的轨迹数据`: only that is not found. Any
  other code but 1, or a reply without the number asked, is inconclusive.
- Each waybill names its number and its transfer number; a waybill named with either is read. A waybill with no row
  yet is listed without a history.
- Rows carry an English and a Chinese wording, which the page shows side by side; the adapter keeps both and stages
  rows by the shared wording rules, the English first. The page hides the rows' place, so it is not read.
- The page shows the destination country and, as 转单号, the number the parcel goes on under, whose carrier it
  doesn't name. Both are read.
- Rows give no zone: each keeps its wall clock in `local_time`.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws. The live check covers
  the route and its not-found answer.
- No place, delivery estimate or weight.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Testing

Set `ANYU_YUNTONG_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/anyu-yuntong`. The not-found check asks an invented number, or
`ANYU_YUNTONG_UNKNOWN_NUMBER` when set.
