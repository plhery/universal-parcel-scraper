# Rensu Logistics

Rensu Logistics (仁速物流, 厦门仁速物流有限公司) is a road freight firm in Xiamen. Its site, rensu56.com, has no
tracker of its own: its 物流查询 link opens the firm's page on 1008656.com, Lanqiao's (蓝桥) tracking platform, under
company id 90875.

## How it works

1. `direct`: one empty `POST https://www.1008656.com/index.aspx?do=waybill&id=90875&keyword=…`, the lookup the
   firm's page sends for a number, through the platform reader in [`../xmlxswl/lanqiaoPage.ts`](../xmlxswl/lanqiaoPage.ts).
   No session, cookie, account or browser.
2. `retry`: the same request once more when the first fails to reach the platform or hangs.

A waybill's reply is JSON, `{"track":[{billdate, content}, …]}`. A number the firm holds no waybill under gets the
script literal `{status:1,msg:'当前查询的单号：…不存在!'}`, read as not found when it names the number asked. Any other
refusal, or a notice about another number, is indeterminate.

## Notes

- The company id in the request is what binds the reply to Rensu: a waybill's reply names neither the firm nor
  the number, so the adapter cannot check either.
- Rows are dated by their day alone, kept as `local_time`. Rows of one day keep the reply's order, which is not
  always the order they happened in.
- Branch staff type some rows by hand, such as the day the truck should leave or when it should arrive. These
  estimates get no stage.
- A row that starts with a place in brackets gives it as the location; contacts and plates inside a row are
  dropped by the shared Lanqiao wording reader.
- The platform can add the truck carrying the goods (`Table1`); it is not read.

## Limitations

No delivery estimate, weight, piece count or proof of delivery: the reply holds the rows alone. The domain
serves many firms, so a pasted platform link names this one by its company id alone.

## Numbers

The public example is seven digits, a shape many carriers share, so there is no detection rule and no recognition:
a lookup asks Rensu only when the user picks it.

## Testing

`npm run test:carriers:live -- carriers/rensu56` reads the public sample, or `RENSU56_TRACKING_NUMBER`.
