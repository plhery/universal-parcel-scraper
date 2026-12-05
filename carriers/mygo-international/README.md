# MYGO

Tracks orders of MYGO (迈购国际, Shenzhen Mygo International Logistics), a Shenzhen forwarder of international
express and cross-border lines. The tracking box of its site, mygo56.com, opens the Intelink (英特灵) OMS platform's
tracking page under the company's id.

## How it works

The adapter is the platform's shared reader ([intelink.ts](../chiao-international/intelink.ts)) with MYGO's company
id, on the platform's host `mms.intelink.net.cn`, which the site's box opens:

1. `direct`: one POST of `{"company":10652,"language":"zh-CN","trackNoList":[number]}` to
   `/ord/order/guest/pod`, as the tracking page sends it, which answers JSON with one record per number asked. A
   number the company does not hold gets a record of the number and `暂无轨迹更新或错误单号` alone, the only not-found.
2. `retry`: the same request once more after it fails to reach the platform or hangs.

The lookup needs no session, cookie, account or CAPTCHA. Recognition asks the same lookup.

## Notes

- The company id comes from the site: its tracking box opens the platform's page with `companyId=10652`, and its
  sign-in link opens `mggj.intelink.net.cn`, which the platform's subdomain lookup
  (`/org/subdomain/guest/headpost?headHost=mggj`) answers as company 10652, 深圳迈购国际供应链管理有限责任公司. The
  platform answers an unknown number the same way under any company id, so the not-found reply alone does not prove
  the tenant.
- The reader takes the one record whose tracking, waybill, transfer or reference number is the whole number asked;
  any other answer is indeterminate.
- The platform writes times as epoch milliseconds, so each row is an instant.
- Rows are staged by their status code where the row has one and the company's guest status list
  (`/ord/pod/status/guest/list?company=10652`) names it; the rest take the shared wording rules. The record's latest
  status code stages the order when no row does. `取消出货放行`, a release withdrawn, has no stage on purpose.

## Limitations

- No MYGO order has been seen found: the found record is read in the layout the platform's tracking page draws.
  Whether rows carry their status code has not been seen.
- No delivery estimate or weight; the delivery carrier's number is not read as a partner.

## Numbers

No public page shows a MYGO number, so there is no rule and the corpus holds no sample. Detection never offers the
carrier: parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

Tracking links open the platform's tracking page with MYGO's company id and the number. Other forwarders share the
page and only the company id names MYGO, so no link rule reads it.

## Testing

Set `MYGO_INTERNATIONAL_TRACKING_NUMBER` (and `MYGO_INTERNATIONAL_UNKNOWN_NUMBER` for the not-found answer) outside
the repository and run `npm run test:carriers:live -- carriers/mygo-international`.
