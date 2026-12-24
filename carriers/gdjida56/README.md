# Jida Logistics

Jida Logistics (继达物流, 佛山市顺德区继达物流有限公司) is a road freight firm in Shunde, Foshan. Its site,
gdjida56.com, has no tracker of its own: its 运单查询 link opens the firm's page on 1008656.com, Lanqiao's (蓝桥)
tracking platform, under company id 85253.

## How it works

1. `direct`: one empty `POST https://www.1008656.com/index.aspx?do=waybill&id=85253&keyword=…`, the lookup the
   firm's page sends for a number, through the platform reader in [`../xmlxswl/lanqiaoPage.ts`](../xmlxswl/lanqiaoPage.ts).
   No session, cookie, account or browser.
2. `retry`: the same request once more when the first fails to reach the platform or hangs.

A waybill's reply is JSON, `{"track":[{billdate, content}, …]}`. A number the firm holds no waybill under gets the
script literal `{status:1,msg:'当前查询的单号：…不存在!'}`, read as not found when it names the number asked. Any other
refusal, or a notice about another number, is indeterminate.

## Notes

- The company id in the request is what binds the reply to Jida: a waybill's reply names neither the firm nor the
  number, so the adapter cannot check either.
- Rows are dated by their day alone, kept as `local_time`.
- The firm hands long-distance goods to a partner network whose hubs it marks 【SX】; those rows name the hubs inside
  the sentence and keep it whole as the description. A row that starts with a branch in brackets, such as 【杏坛】,
  gives it as the location.
- The collection row names whoever signed (签收人[…]), which the result gives as the signer. The shared Lanqiao
  reader cuts it from the wording, with any phone or plate a row gives.
- The platform can add the truck carrying the goods (`Table1`); it is not read.

## Limitations

No delivery estimate, weight, piece count or proof of delivery: the reply holds the rows alone. The domain
serves many firms, so a pasted platform link names this one by its company id alone.

## Numbers

The public example is seven digits, a shape many carriers share, so there is no detection rule and no recognition:
a lookup asks Jida only when the user picks it.

## Testing

`npm run test:carriers:live -- carriers/gdjida56` reads the public sample, or `GDJIDA56_TRACKING_NUMBER`.
