# Qiantong Logistics

Qiantong Logistics (香港乾通物流) of Tsim Sha Tsui, Hong Kong, carries goods both ways between Hong Kong and mainland
China, with warehousing and customs clearance.

## How it works

1. `direct`: one `GET https://chintongex.com/api/mer/goodsInfo/trackingNumber?trackingNumber={number}`, the request
   the tracking page at `chintongex.com/#/track` makes. No session or CAPTCHA.
2. `retry`: one more request when the first fails to reach the lookup or hangs. The first gets half of the budget.

## Notes

- An empty `body` is the answer for a number the firm does not hold. Any code but 200 is an unfinished lookup.
- Only the waybill whose `orderNumber` is the number asked is read.
- The waybill's status is a number the page's legend words (在途, 揽收, 签收 and so on), which stages the parcel. 已清关
  (customs cleared) reads as in transit, though the page colours it like a delivery. Rows carry no code and are staged
  by the shared wording rules; they keep their wall clock and place, newest first, as the reply gives no zone.
- The destination is kept when it is a country code or an English country name.

## Limitations

- No Qiantong waybill has been seen found under a public number: the found reply is read as the tracking page reads
  it. The live check covers the route and its not-found answer.
- A 转单 (redirected) status names no next carrier or number. No delivery estimate.

## Numbers

No public page shows a Qiantong number, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The site keeps its pages in the address fragment. `chintongex.com/#/track?number=<number>` opens the tracking page
and searches, and the library reads the number from the fragment. The same path without the fragment answers 404.

## Testing

`QIANTONG_HK_TRACKING_NUMBER=… QIANTONG_HK_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/qiantong-hk`
