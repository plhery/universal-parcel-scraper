# Quanwang Logistics

Quanwang Logistics (广东全网物流) is a less-than-truckload platform in Guzhen, Zhongshan, that pools some thirty
direct freight lines from the town's lighting trade to China's provincial capitals. Its site is gdqwwl.com.

## How it works

The tracker is the firm's WeChat page on `wx.gdqwwl.com:8080`, an XBM form that the home page links as 物流查询.

1. `direct`: a GET of `/XBM_RootDir/TPL_Base/FORM_99_5.bsp` gives the form's opaque references (`ViewState`,
   `Action` and the reference its button submits), then a POST to `XBM_Service.bsp?EXEC` sends them with the
   number and an empty name or phone. No session, cookie, account or captcha.
2. `retry`: the same lookup once more when the first fails to reach the tracker or hangs.

The tracker answers plain HTTP only.

The page shows the waybill's fields, among them the shipper, the consignee, the destination's province and city and
whether it goes from door or station to door or station, then its rows oldest first: a time, a Chinese wording, and
the handler, plate, driver, phone and remark. Of those, only the driver and phone of the delivery round are read. A number the system holds nothing for gets the same page with
every field empty and no rows, read as not found. A page whose waybill or hand-written number is not the one asked
is indeterminate, so a lookup by the hand-written number works too.

## Notes

- The rows keep their wall clock; the page gives no zone.
- A signature row names the signatory after `签收人：`: that is who signed, and the wording goes without the name and
  any phone.
- The city a row says the freight reached is its location.
- The wordings are staged by `statuses.json`, whose `{place}` stands for the shipper or the city; others fall
  to the shared wording rules. The page's status menu is not read.

## Limitations

No delivery estimate. The goods and the payment's state on the page are not returned.

## Numbers

The public example is twelve digits, a date and a serial, a shape many carriers share, so there is no detection
rule and no recognition: a lookup asks Quanwang only when the user picks it.

## Links

The search link is the tracker's form on wx.gdqwwl.com:8080, which the site links as 物流查询, over plain HTTP
as it serves no HTTPS.

## Testing

`npm run test:carriers:live -- carriers/gdqwwl` reads the public sample, or `GDQWWL_TRACKING_NUMBER`.
