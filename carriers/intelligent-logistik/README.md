# Intelligent Logistik

Intelligent Logistik (Intelligent Courier S.R.L.) is a courier in Bucharest that delivers under its
own AWB numbers. Its site is intelligentlogistik.ro.

## How it works

Its tracking page at `https://app.couriermanager.eu/cscourier/Main` is a tenant of CourierManager, a
courier software platform, with `appcont=1311`. It is read by the shared reader in [24Curier's
couriermanager.ts](../24curier/couriermanager.ts), described in [24Curier's
README](../24curier/README.md):

1. `direct`: `GET Main?tracking=true&appcont=1311&onlyCodes=false&awbno=<AWB>`, which answers
   server-rendered HTML without a session, key, CAPTCHA or browser.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A reply that repeats the AWB in its search form and adds nothing is the platform's answer for an
AWB it does not hold. A browser check, another page, a redirect or a refused request keeps its
failure kind.

## Notes

- The page is bound to Intelligent Logistik's `appcont` by its search form and to the whole AWB by
  the form and the history's AWB.
- Rows keep their wall clocks with no instant, as the page gives no zone. The platform's status name
  stages the shipment where the rows cannot, as on every courier of the platform.

## Limitations

- No Intelligent Logistik AWB the tracker finds is public. The found layout is read from public
  replies of other couriers on the platform, and the live check covers the request and the empty
  page.
- Intelligent Logistik's own row wordings are not known; rows the shared rules cannot stage take the
  status's stage.

## Numbers

No public page shows an Intelligent Logistik number or its layout, so there is no rule. The tests
use made-up numbers.

## Links

The tracking page opens an AWB from its `awbno` parameter. CourierManager serves every courier
on it from one host and tells them apart by `appcont`, so the library builds and reads only
addresses with Intelligent Logistik's `appcont=1311`.

## Testing

`INTELLIGENT_LOGISTIK_TRACKING_NUMBER=… INTELLIGENT_LOGISTIK_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/intelligent-logistik`
