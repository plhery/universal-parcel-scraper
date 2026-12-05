# BCGJ

Tracks orders of BCGJ (彬诚国际, 东莞市彬诚供应链管理有限公司), a Dongguan forwarder of international express, air
and sea lines. The tracking box of its site, bcgj56.com, opens the Intelink (英特灵) OMS platform's tracking page
under the company's id.

## How it works

The adapter is the platform's shared reader ([intelink.ts](../chiao-international/intelink.ts)) with BCGJ's company
id, on the platform's host `mms.intelink.net.cn`, which the site's box opens:

1. `direct`: one POST of `{"company":10537,"language":"zh-CN","trackNoList":[number]}` to
   `/ord/order/guest/pod`, as the tracking page sends it, which answers JSON with one record per number asked. A
   number the company does not hold gets a record of the number and `暂无轨迹更新或错误单号` alone, the only not-found.
2. `retry`: the same request once more after it fails to reach the platform or hangs.

The lookup needs no session, cookie, account or CAPTCHA. Recognition asks the same lookup.

## Notes

- The company id comes from the site: its tracking box opens the platform's page with `companyId=10537`, and its
  sign-in link opens `dgbc.intelink.net.cn`, which the platform's subdomain lookup
  (`/org/subdomain/guest/headpost?headHost=dgbc`) answers as company 10537, 彬诚国际. The platform answers an unknown
  number the same way under any company id, so the not-found reply alone does not prove the tenant.
- The reader takes the one record whose tracking, waybill, transfer or reference number is the whole number asked;
  any other answer is indeterminate.
- The platform writes times as epoch milliseconds, so each row is an instant.
- Rows are staged by their status code where the row has one and the company's guest status list
  (`/ord/pod/status/guest/list?company=10537`) names it; the rest take the shared wording rules. The record's latest
  status code stages the order when no row does. BCGJ adds steps of its own for flights, customs and the Hong Kong
  crossing. `内部信息`, an internal note, and `取消出货放行`, a release withdrawn, have no stage on purpose.

## Limitations

- No BCGJ order has been seen found: the found record is read in the layout the platform's tracking page draws.
  Whether rows carry their status code has not been seen.
- No delivery estimate or weight; the delivery carrier's number is not read as a partner.

## Numbers

No public page shows a BCGJ number, so there is no rule and the corpus holds no sample. Detection never offers the
carrier: parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

Tracking links open the platform's tracking page with BCGJ's company id and the number. Other forwarders share the
page and only the company id names BCGJ, so no link rule reads it.

## Testing

Set `BINCHENG_INTERNATIONAL_TRACKING_NUMBER` (and `BINCHENG_INTERNATIONAL_UNKNOWN_NUMBER` for the not-found answer)
outside the repository and run `npm run test:carriers:live -- carriers/bincheng-international`.
