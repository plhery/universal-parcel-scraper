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
- After customs the rows are the domestic courier's own. The adapter reads who signed, the pickup point and the courier
  with their phone from its sentences (`core/result/relayed.ts`), and the destination, a province and a town, as the
  address.
- The reply names China Post beside its number. The adapter gives the number alone: all of China Post's rows are here,
  and asking it would list them twice. It gives no destination country either, as Yunda's numbers share the layout and
  a parcel to China under such a number would be looked up at Yunda.
- The page writes "Australia" after every origin town, so an origin gives Australia as the country.
- Rows give no zone and are written in Australia and China: each keeps its wall clock in `local_time`.

## Limitations

- No sample is known whose rows a delivery in Australia would show: all go to mainland China with China Post.
- The reply's `Delivered` flag is not read: it is also true for a parcel that still waits at a pickup point.
- No delivery estimate. The departure date, the ID upload and the duration are not read, nor the weight, which has no
  unit.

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
