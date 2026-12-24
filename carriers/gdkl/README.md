# Kuailong Logistics

Kuailong Logistics (快龙物流, 广东快龙供应链管理有限公司) is a road freight and supply chain firm in
Guangzhou. Its site's waybill page (运单查询, `pg-kd.html`) looks a number up through the site itself.

## How it works

1. `direct`: one `POST http://www.gdkuailong.com/?c=plugin&pluginid=kd100` with the number as
   `ordernum`, as the waybill page sends it. No cookie, session or CAPTCHA. The reply is an HTML
   fragment: the number it answers about, then a list of rows, each a wall clock, the wording and,
   after ` - `, the place.
2. `retry`: one more try when the request fails to reach the site or hangs. The first gets half of
   the budget, so the retry fits in the rest.

- The reply must name the number asked. 运单号不存在 alone is the answer for a number the firm holds no
  waybill under, which is not found. An empty reply is what the page reports as 查询失败 (query
  failed), which is inconclusive.
- The firm has rebuilt its site without the waybill page. The query's address now redirects to the home page,
  which the adapter reports as tracking unavailable.

## Notes

- The rows give no zone. The firm works in China, so each row keeps its wall clock in `local_time`
  and is dated on China's clock, with `carrier` as the basis.
- A signer, a driver, a plate and any phone number are cut from the wordings through the Lanqiao
  reader's rules in [`../anjiexin56/lqfast.ts`](../anjiexin56/lqfast.ts), as its wordings are the
  platform's templates (已收件入库, 已分流出库). Who signed is a field of the result, as is a driver
  the row of a round names (司机), which no reply has shown yet.
- The test number's newest row reads 测试 (test), a row the firm wrote with no place. It is left
  without a stage, so the waybill keeps the stage of the row before it.
- The firm's wordings are in [`statuses.json`](statuses.json).

## Limitations

- No delivery estimate, weight or proof of delivery: the reply holds none.
- The page posts the number, so there is no tracking link.

## Numbers

The test number is a bare run of seven digits, which says nothing about the firm, so no rule claims
it and the adapter answers explicit selection. It and its source are in [`numbers.json`](numbers.json).

## Links

The help link is the contact page (联系我们) on www.gdkuailong.com, and the canary checks its home page.
The site answers over HTTPS and sends plain HTTP there.

## Testing

`GDKL_TRACKING_NUMBER=… GDKL_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/gdkl`
