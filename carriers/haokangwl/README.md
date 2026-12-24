# Haokang Logistics

Haokang Logistics (豪康物流, 成都市豪康物流有限公司) is a road freight firm in Chengdu that carries
full and part loads across China. Its waybills are on Lanqiao's TMS (蓝桥, lqfast.com); its site,
haokangwl.cn, links the platform's waybill query page under the firm's company id. The catalog id
follows Kuaidi100's code.

## How it works

1. `direct`: one `GET https://wx.lqfast.com/Pub/GET_TYD_DETAIL` with the firm's company id and the
   number, through the platform reader in [`../anjiexin56/lqfast.ts`](../anjiexin56/lqfast.ts). Its
   README describes the request, the not-found answer and the checks.
2. `retry`: one more try when the request fails to reach the portal or hangs.

- The record must carry the number asked as its waybill number (运单号) or cargo number (货号, the
  waybill number and the piece count), and name Haokang as its carrier (`cygsname`) when it names
  one.

## Notes

- The company id holds `+` and `/`. The site's link writes them bare, the catalog's search page
  percent-encodes them, and the link rules accept both.
- The platform's waybill page sends a browser outside WeChat to WeChat's sign-in under the firm's
  company id, so no tracking link is published; the search page still opens.
- Rows are dated on China's clock with `carrier` as the basis, each keeping its wall clock.
- The row with the expected arrival ends with the destination site's phone; the platform reader
  drops the phone and its label.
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

`HAOKANGWL_TRACKING_NUMBER=… HAOKANGWL_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/haokangwl`
