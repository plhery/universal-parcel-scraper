# AuExpress

AuExpress (澳邮), the trading name of STS Logistics (Australia), based in Sydney with a Melbourne branch, ships
parcels and freight between Australia and China. Its site is auexpress.com.

## How it works

1. `direct`: one `GET https://aueapi.aws-api-gateway.auexpress.cn/api/ShipmentOrderTrack/EN?OrderId={number}`, as the
   site's tracking page sends it in English, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- The service answers a number it does not hold in one of two ways, by the number's layout: HTTP 400 with the warning
  "Shipment Order does not exist." and no rows, or a shipment without a number whose only row says "Order does not
  exist". Only those are not found. Any other failure, HTTP status or reply without a shipment number is inconclusive.
- A shipment must name the number asked as its order number or its transfer number.
- The page draws the shipment's rows newest first: a time, a process centre and a status, which may be a link to the
  domestic courier. The adapter reads the link's text, and the rows take the shared wording rules.
- Rows give no zone and are written in Australia and China: each keeps its wall clock in `local_time`.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws. The live check covers
  the route and both not-found answers.
- The reply's `Delivered` flag is not read: the page ignores it and no found reply has shown what sets it.
- No delivery estimate. The service and the domestic courier's number, which the page shows without naming the
  courier, are read, and Australia as the origin, which the page writes after every origin town. The departure date,
  the towns, the ID upload and the duration are not read, nor the weight, which has no unit.

## Numbers

Its waybills read `ZA` or `ZZ` and eleven digits on the public samples, so detection suggests it for that layout at
low confidence (`auexpress-z`). China Post's `ZA` numbers share the layout; China Post's rule asks for an S10 serial
check that about one AuExpress waybill in eleven passes by chance, so it only suggests China Post beside AuExpress
and recognition asks both: AuExpress through its tracking service. Other numbers reach it by an explicit carrier or a universal provider's carrier name. The
adapter takes 5 to 40 letters, digits and hyphens.

## Links

Tracking links carry the number as `OrderId` on its tracking page, which draws that number's shipment in the browser.

## Testing

Set `AUEXPRESS_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/auexpress`. The not-found checks ask an invented number of each layout;
`AUEXPRESS_UNKNOWN_NUMBER` replaces the first.
