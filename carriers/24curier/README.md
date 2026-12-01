# 24Curier

24Curier (24 Avangard Curier S.R.L.) is a national courier in Romania that delivers under its own AWB
numbers. Its site is 24curier.ro.

## How it works

Its tracking page is a tenant of CourierManager, a courier software platform that serves its
couriers from `https://app.couriermanager.eu/cscourier/Main` or their own hosts and tells them
apart by `appcont` (24Curier's is `13`). The shared reader in [couriermanager.ts](couriermanager.ts)
reads it for every courier in the catalogue on the platform:

1. `direct`: `GET Main?tracking=true&appcont=13&onlyCodes=false&awbno=<AWB>`, the address the
   courier's tracking links use, which answers server-rendered HTML without a session, key, CAPTCHA
   or browser. The page's form posts the same parameters and gets the same page.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Every reply repeats the search form with the AWB. A found shipment adds the platform's status name,
a progress rail, the AWB again and the history. A reply that repeats the AWB and adds nothing is the
platform's answer for an AWB it does not hold. A browser check, another page, a redirect or a
refused request keeps its failure kind.

## Notes

- The page is bound to the courier by the `appcont` its form posts to and to the whole AWB by the
  form's value and the history's AWB. An `appcont` the platform does not know gets its default page
  titled `Courier Manager`, without a courier's logo, which is a transport failure, not a missing
  parcel. A courier whose own page keeps that title, as [Eco Courier's](../eco-courier/README.md)
  does, is told from it by its logo. A notice above the form, which no reply seen has shown, is
  indeterminate.
- The history lists a heading per day (a date, after a word for today in the courier's language)
  with rows of a clock and the courier's wording, oldest first. Rows keep their wall clocks with no
  instant, as the page gives no zone.
- The status name is the platform's own, from the list in its API documentation
  (`Main?apiDocs=true`). A delivery, a return or a cancellation it records stands, and it leads
  when the newest row has no stage or the rows trail it. Rows are staged by the wordings seen on the
  platform's pages, then by the shared wording rules; see [status.ts](status.ts).
- The progress rail repeats the status in four steps and is not kept. The page's certificate
  buttons are not followed.

## Limitations

- No 24Curier AWB is public. The found layout is read from public replies of two other couriers on
  the platform, and the live check of 24Curier's tenant covers the request and the empty page.
- 24Curier's own row wordings are not known; rows the shared rules cannot stage take the status's
  stage.

## Numbers

No public page shows a 24Curier number or its layout, so there is no rule. The tests use made-up
numbers and the public numbers of the other couriers.

## Links

The tracking page opens an AWB from its `awbno` parameter. CourierManager serves every courier on it
from one host and tells them apart by `appcont`, so the library builds and reads only addresses
with 24Curier's `appcont=13`.

## Testing

`TWENTYFOUR_CURIER_TRACKING_NUMBER=… TWENTYFOUR_CURIER_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/24curier`
