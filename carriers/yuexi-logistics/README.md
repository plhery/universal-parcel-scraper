# YXL Logistics

YXL Logistics, 悦希国际物流, is a forwarder in Shenzhen. Its logo reads YXL; its site text and the tracking services
write YXI or YXIL, which are aliases. It ships goods by sea, land and air from China to Hong Kong, Indonesia, Malaysia,
the Philippines, Singapore, Thailand and Vietnam, with warehousing and consolidation for overseas Chinese and students.
Its site is yxlg.com.

## How it works

1. `direct`: one `POST https://tms.yxlg.com/ord/order/guest/pod` with `{"company": "80300", "trackNoList": [number]}`,
   the request the tracking page at `www.yxlg.com/track.html` makes. `80300` is the firm's code on its order system,
   written in the page. No session or CAPTCHA.
2. `retry`: one more request when the first fails to reach the lookup or hangs. The first gets half of the budget.

## Notes

- A number without a track comes back as an entry holding only the number and the message 暂无轨迹更新或错误单号 (no
  track yet, or a wrong number), which reads as not found. Any code but `"0"` is an unfinished lookup.
- Only the entry whose `trackNo` is the number asked is read.
- Row times are epoch milliseconds, so events carry their instant. Rows keep their station, newest first, as the page
  sorts them.
- The order's state stages the parcel by the shared wording rules; when they do not read it, the latest row they read
  does. The origin station is not kept. The destination is kept when it is a country code or an English country name.

## Limitations

- No YXL Logistics shipment has been seen found under a public number: the found reply is read as the tracking page
  reads it. The live check covers the route and its not-found answer.
- A booked shipment that has no track yet answers the same message as a wrong number. No delivery estimate.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

`www.yxlg.com/track.html?no=<number>` opens one shipment: the home page's search builds it. Its former domain,
yxilogistics.com, serves an older site over HTTP only, as its HTTPS certificate names yxlg.com, so no link rule reads
it.

## Testing

`YUEXI_LOGISTICS_TRACKING_NUMBER=… YUEXI_LOGISTICS_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/yuexi-logistics`
