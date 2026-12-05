# RSD

Tracks orders of RSD (锐速达国际物流, 上海锐速达国际物流有限公司), a Shanghai forwarder of cross-border lines. Its site,
rsdexp.com, links the Intelink (英特灵) OMS platform under its own host, `rsdexp.intelink.net.cn`.

## How it works

The adapter is the platform's shared reader ([intelink.ts](../chiao-international/intelink.ts)) with RSD's company
id, on the tenant host the site links:

1. `direct`: one POST of `{"company":10226,"language":"zh-CN","trackNoList":[number]}` to
   `/ord/order/guest/pod`, as the platform's tracking page sends it, which answers JSON with one record per number
   asked. A number the company does not hold gets a record of the number and `暂无轨迹更新或错误单号` alone, the only
   not-found.
2. `retry`: the same request once more after it fails to reach the platform or hangs.

The lookup needs no session, cookie, account or CAPTCHA; the platform's CAPTCHA guards its sign-in only.
Recognition asks the same lookup.

## Notes

- The company id comes from the platform: the page on `rsdexp.intelink.net.cn` asks
  `/org/subdomain/guest/headpost?headHost=rsdexp` for its company, which answers 10226. The platform answers an
  unknown number the same way under any company id, so the not-found reply alone does not prove the tenant; the
  subdomain answer and the company's guest status list (`/ord/pod/status/guest/list?company=10226`), with its own
  wordings, do.
- The platform registers the company as 上海维马纳供应链管理有限公司, VMN Express (维马纳国际物流), whose own site is
  closed. rsdexp.com's 17TRACK link names that company as its source and 17TRACK lists RSD and VMN Express with the
  same contact, so the carrier takes both names.
- The site's own box posts to `rsdexp.com/index/wuliu.html`, a page that draws the same destination and
  transfer-warehouse fields and an empty table for an unknown number. The adapter asks the platform, whose reply
  names the number and says when it holds no order.
- The reader takes the one record whose tracking, waybill, transfer or reference number is the whole number asked;
  any other answer is indeterminate.
- The platform writes times as epoch milliseconds, so each row is an instant.
- Rows are staged by their status code where the row has one and the company's guest status list names it; the
  rest take the shared wording rules. The record's latest status code stages the order when no row does. RSD
  renames some of the platform's steps and adds flight and customs steps of its own. Its `OQ` is `节假日`, a holiday
  notice, and has no stage on purpose, nor does `取消出货放行`, a release withdrawn.

## Limitations

- No RSD order has been seen found: the found record is read in the layout the platform's tracking page draws.
  Whether rows carry their status code has not been seen.
- No delivery estimate or weight; the delivery carrier's number is not read as a partner.

## Numbers

No public page shows an RSD number, so there is no rule and the corpus holds no sample. Detection never offers the
carrier: parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

Tracking links open the platform's tracking page on RSD's host with its company id and the number. Only the company
id names RSD, so no link rule reads it.

## Testing

Set `RSD_EXPRESS_TRACKING_NUMBER` (and `RSD_EXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the repository
and run `npm run test:carriers:live -- carriers/rsd-express`.
