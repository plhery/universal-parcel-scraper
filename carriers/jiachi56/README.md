# Jiachi Logistics

Jiachi Logistics (嘉驰物流, 深圳市嘉驰物流有限公司) is a road freight firm in Shenzhen. Its waybills
are on Lanqiao's TMS (蓝桥, lqfast.com). Its own site no longer resolves; it linked the platform's
waybill portal under the firm's company id, which still answers.

## How it works

1. `direct`: one `GET https://wx.lqfast.com/Pub/GET_TYD_DETAIL` with the firm's company id and the
   number, through the platform reader in [`../anjiexin56/lqfast.ts`](../anjiexin56/lqfast.ts). Its
   README describes the request, the not-found answer and the checks.
2. `retry`: one more try when the request fails to reach the portal or hangs.

- The record must carry the number asked as its waybill number (运单号) or cargo number (货号, the
  waybill number and the piece count), and name a Jiachi company as its carrier (`cygsname`) when
  it names one.

## Notes

- Rows are dated on China's clock with `carrier` as the basis, each keeping its wall clock. The
  signing row's clock comes without the leading zeros of its month and day; the reader pads it.
- The record's state (已分流) lags the rows: the portal heads the samples with it above a timeline
  whose newest row is the signature. The stage comes from the rows.
- The signing row's template names the signer between 由 and 签收. That slot is empty on the
  samples, and the row keeps the wording the portal shows; a named signer becomes a result field.
- The rows name no place in brackets, so events carry no location.
- The record names the shipper and the consignee, which are the sender and the recipient. Their phones are
  not read.
- The firm's wordings are in [`statuses.json`](statuses.json).

## Limitations

- No weight or proof of delivery: the portal shows the piece count and the signed receipt, which
  are not read.

## Numbers

The waybill numbers are bare runs of eight digits, which say nothing about the firm, so no rule
claims them and the adapter answers explicit selection. The samples and their sources are in
[`numbers.json`](numbers.json).

## Testing

`JIACHI56_TRACKING_NUMBER=… JIACHI56_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/jiachi56`
