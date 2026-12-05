# 11000Miles

Tracks orders of 11000Miles, the brand of Jidi International Logistics (Shenzhen), a cross-border forwarder with
lines to Europe and the United States, European trucking and last-mile delivery. The tracking box of its site,
11000miles.com, opens the Intelink (英特灵) OMS platform's tracking page under the company's id.

## How it works

The adapter is the platform's shared reader ([intelink.ts](../chiao-international/intelink.ts)) with 11000Miles'
company id, on the platform's host `mms.intelink.net.cn`, which the site's box opens:

1. `direct`: one POST of `{"company":10355,"language":"zh-CN","trackNoList":[number]}` to
   `/ord/order/guest/pod`, as the tracking page sends it, which answers JSON with one record per number asked. A
   number the company does not hold gets a record of the number and `暂无轨迹更新或错误单号` alone, the only not-found.
2. `retry`: the same request once more after it fails to reach the platform or hangs.

The lookup needs no session, cookie, account or CAPTCHA. Recognition asks the same lookup.

## Notes

- The company id comes from the site: its tracking form carries `companyId` 10355 as a hidden field. The platform
  answers an unknown number the same way under any company id, so the not-found reply alone does not prove the
  tenant; the platform's guest status list (`/ord/pod/status/guest/list?company=10355`) lists the company's own
  codes, where a made-up id lists none.
- The reader takes the one record whose tracking, waybill, transfer or reference number is the whole number asked;
  any other answer is indeterminate.
- The platform writes times as epoch milliseconds, so each row is an instant.
- Rows are staged by their status code where the row has one and the company's guest status list names it; the
  rest take the shared wording rules. The record's latest status code stages the order when no row does.
  `取消出货放行`, a release withdrawn, has no stage on purpose. The company adds two delay steps, `抵港延误` and
  `开船延误`, which leave the goods in transit.

## Limitations

- No 11000Miles order has been seen found: the found record is read in the layout the platform's tracking page
  draws. Whether rows carry their status code has not been seen.
- No delivery estimate or weight; the delivery carrier's number is not read as a partner.

## Numbers

Its tracking box takes order numbers. No public page shows one, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

Tracking links open the platform's tracking page with 11000Miles' company id and the number. Other forwarders share
the page and only the company id names 11000Miles, so no link rule reads it.

## Testing

Set `JIDI_11000MILES_TRACKING_NUMBER` (and `JIDI_11000MILES_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/jidi-11000miles`.
