# Yulong Logistics

Yulong Logistics (裕隆物流, 岳阳裕隆物流有限公司) is a road freight firm based in Yueyang with a
branch in Guangzhou. Its waybills are on Lanqiao's TMS (蓝桥, lqfast.com); its site links the
platform's waybill query page under the firm's company id.

## How it works

1. `direct`: one `GET https://wx.lqfast.com/Pub/GET_TYD_DETAIL` with the firm's company id and the
   number, through the platform reader in [`../anjiexin56/lqfast.ts`](../anjiexin56/lqfast.ts). Its
   README describes the request, the not-found answer and the checks.
2. `retry`: one more try when the request fails to reach the portal or hangs.

- The record must carry the number asked as its waybill number (运单号) or cargo number (货号), and
  name a Yulong company as its carrier (`cygsname`) when it names one.

## Notes

- The company id holds `+` and `/`. The site's link writes them bare in the page fragment, the
  catalog's portal links percent-encode them, and the link rules accept both.
- Rows are dated on China's clock with `carrier` as the basis, each keeping its wall clock.
- 已到货 is the arrival at the destination branch. The row does not say whether the consignee
  collects the freight there or the branch delivers it, so it stays in transit.
- The pickup row names the signer in square brackets; the platform reader cuts the wording before it
  and gives the signer as a result field.
- The firm's wordings are in [`statuses.json`](statuses.json).

## Limitations

- No weight or proof of delivery: the portal shows the piece count and the signed receipt, which
  are not read.

## Numbers

The waybill numbers are bare runs of seven digits, which say nothing about the firm, so no rule
claims them and the adapter answers explicit selection. The samples and their sources are in
[`numbers.json`](numbers.json).

## Testing

`YULONGWULIU_TRACKING_NUMBER=… YULONGWULIU_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/yulongwuliu`
