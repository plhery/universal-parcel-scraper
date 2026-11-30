# FAN Courier Moldova

FAN Courier Moldova, Fan Transportation SRL of Chișinău, is a Moldovan courier for parcels and
documents, delivered across Moldova and abroad. It carries the brand of Romania's
[FAN Courier](../fan-courier/README.md) but is a separate company with a tracker of its own.

## How it works

Its tracking page at `https://app.fancourier.md/fan/Main` is a tenant of CourierManager, a courier
software platform, with `appcont=3895`. It is read by the shared reader in [24Curier's
couriermanager.ts](../24curier/couriermanager.ts), described in [24Curier's
README](../24curier/README.md):

1. `direct`: `GET Main?tracking=true&appcont=3895&onlyCodes=false&awbno=<AWB>`, which answers
   server-rendered HTML without a session, key, CAPTCHA or browser.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A reply that repeats the AWB in its search form and adds nothing is the platform's answer for an
AWB it does not hold. A browser check, another page, a redirect or a refused request keeps its
failure kind.

## Notes

- The page is bound to FAN Courier Moldova's `appcont` by its search form and to the whole AWB by
  the form and the history's AWB.
- Rows keep their wall clocks with no instant, as the page gives no zone. The platform's status name
  stages the shipment where the rows cannot, as on every courier of the platform.

## Limitations

- No FAN Courier Moldova AWB the tracker finds is public. The found layout is read from public
  replies of other couriers on the platform, and the live check covers the request and the empty
  page.
- FAN Courier Moldova's own row wordings are not known; rows the shared rules cannot stage take the
  status's stage.

## Numbers

Its layout is not published, so there is no rule. The one public number, from an archived
tracking link, is in [numbers.json](numbers.json); the tracker no longer holds it. The tests use it
for the not-found answer and a made-up number for a found shipment.

## Links

The tracker opens an AWB from its `awbno` parameter. Its host also serves the other
CourierManager couriers, chosen by `appcont`, and shows FAN Courier Moldova's page when the
parameter is absent, so the library reads addresses with `appcont=3895` or none.

## Testing

`FAN_COURIER_MD_TRACKING_NUMBER=… FAN_COURIER_MD_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/fan-courier-md`
