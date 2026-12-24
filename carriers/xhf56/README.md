# Xinhongfu Logistics

Xinhongfu Logistics (奔力供应链, 深圳市鑫宏福物流管理有限公司) is a Shenzhen freight and warehousing
firm. Its waybills are on Lanqiao's TMS (蓝桥, lqfast.com); the query form on its site, xhf56.com,
posts to the platform's query page under the firm's company id.

## How it works

1. `direct`: one `GET https://wx.lqfast.com/Pub/GET_TYD_DETAIL` with the firm's company id and the
   number, through the platform reader in [`../anjiexin56/lqfast.ts`](../anjiexin56/lqfast.ts). Its
   README describes the request, the not-found answer and the checks.
2. `retry`: one more try when the request fails to reach the portal or hangs.

- The portal answers only for the company id it is asked under. The record's waybill number (`unit`)
  or cargo number (`billno`) must be the number asked.

## Notes

- No Xinhongfu waybill has been seen. The portal's reply, found or not, lists the row templates the firm
  set up (开单入库, 【…】短驳至【…】, 第…次配载发车, 到达卸货, 第…次送货, 转送至【…】, 分流出库,
  办理提货 and the return receipt's rows), so [`statuses.json`](statuses.json) stages those wordings.
  It has no 签收 template: 办理提货 closes the waybill. Rows staff type by hand (跟踪记录, 出库记录,
  手动跟踪) go through the shared wording rules.
- Rows are dated on China's clock with `carrier` as the basis, each keeping its wall clock.
- A row that starts with a place in brackets gives it as the location. The reader drops the signer
  and the plates the templates name from the wording; the signer is a result field.
- The company id holds a plus sign, which links carry escaped or not.

## Limitations

- No delivery estimate, weight or proof of delivery.

## Numbers

No public page shows one of its numbers or states their layout, so there is no rule and the corpus
holds no sample. Detection never offers the carrier: parcels reach it by an explicit carrier, a
portal link or a universal provider's carrier name.

## Testing

Set `XHF56_TRACKING_NUMBER` (and `XHF56_UNKNOWN_NUMBER` for another not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/xhf56`.
