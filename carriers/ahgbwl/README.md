# Shunshanfa Logistics

Shunshanfa Logistics (顺善发物流, 无锡顺善发供应链管理有限公司) carries road freight out of Wuxi.
Its waybills are on Lanqiao's TMS (蓝桥, lqfast.com). The sites of its group, Anhui Guangbo
(ahgbwl.com, which Kuaidi100 links for the firm) and Wuxi Guangbo (wxgbwl.cn, as 顺善发查询), link
the platform's waybill portal under the firm's company id. The catalog id follows Kuaidi100's code.

## How it works

1. `direct`: one `GET https://wx.lqfast.com/Pub/GET_TYD_DETAIL` with the firm's company id and the
   number, through the platform reader in [`../anjiexin56/lqfast.ts`](../anjiexin56/lqfast.ts). Its
   README describes the request, the not-found answer and the checks.
2. `retry`: one more try when the request fails to reach the portal or hangs.

- The record must carry the number asked as its waybill number (运单号) or cargo number (货号, as
  the firm writes it with its hyphens), and name Shunshanfa as its carrier (`cygsname`) when it
  names one. Wuxi Guangbo's own waybills sit under another company id.

## Notes

- Rows are dated on China's clock with `carrier` as the basis, each keeping its wall clock.
- The pickup row names the signer in square brackets; the platform reader cuts the wording before
  it and reads the signer. The record names the shipper and the consignee, which are the sender and the
  recipient; their phones are not read.
- The firm enters its sorting row (分流出库) days after the freight was signed for or collected,
  while the portal heads the waybill with the record's state, 已签收. The row is left without a
  stage, so a signature before it stands. A waybill sorted but not yet on its way reads as accepted.
- The firm's wordings are in [`statuses.json`](statuses.json).

## Limitations

- No weight or proof of delivery: the portal shows the piece count and the signed receipt, which
  are not read.

## Numbers

The waybill numbers are bare runs of seven digits, which say nothing about the firm, so no rule
claims them and the adapter answers explicit selection. The samples and their sources are in
[`numbers.json`](numbers.json).

## Testing

`AHGBWL_TRACKING_NUMBER=… AHGBWL_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/ahgbwl`
