# Zhongbang Logistics

Zhongbang Logistics (众邦物流, 昆山众邦物流有限公司) is a road freight firm in Kunshan. Its waybills
are on Lanqiao's TMS (蓝桥, lqfast.com). Its company page on 561861.cn, which Kuaidi100 links, is
gone; the platform's waybill portal still answers under the company id that page carried.

## How it works

1. `direct`: one `GET https://wx.lqfast.com/Pub/GET_TYD_DETAIL` with the firm's company id and the
   number, through the platform reader in [`../anjiexin56/lqfast.ts`](../anjiexin56/lqfast.ts). Its
   README describes the request, the not-found answer and the checks.
2. `retry`: one more try when the request fails to reach the portal or hangs.

- The record must carry the number asked as its waybill number (运单号) or cargo number (货号, the
  waybill number and the piece count), and name a Zhongbang company as its carrier (`cygsname`)
  when it names one.

## Notes

- Rows are dated on China's clock with `carrier` as the basis, each keeping its wall clock.
- The record names the shipper, the consignee with the delivery address, and whoever collected the freight:
  the sender, the recipient and the signer. The phones are not read. The tenant's truck templates add the plate (车牌号【…】), which the
  reader drops.
- The firm's wordings, and the row templates its portal settings word, are in
  [`statuses.json`](statuses.json). The return receipt's rows are paperwork and leave the stage of
  the row before them.

## Limitations

- No weight or proof of delivery: the portal shows the piece count and the signed receipt, which
  are not read.

## Numbers

The waybill numbers are bare runs of seven digits, which say nothing about the firm, so no rule
claims them and the adapter answers explicit selection. The samples and their sources are in
[`numbers.json`](numbers.json).

## Testing

`ZHONGBANG_TRACKING_NUMBER=… ZHONGBANG_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/zhongbang`
