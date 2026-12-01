# Freeway Couriers

Freeway Couriers is a South African courier. Its tracker links its website, freewaycouriers.co.za.
Its AWBs are on its CourierManager tracker.

## How it works

Its tracker is its account, `appcont` 3401, on CourierManager's shared host,
`https://app.couriermanager.eu/cscourier/Main`. The shared CourierManager tracker in [24curier's
couriermanager.ts](../24curier/couriermanager.ts), described in [24curier's
README](../24curier/README.md), reads it with this account:

1. `direct`: `GET /cscourier/Main?tracking=true&appcont=3401&onlyCodes=false&awbno=<AWB>`, which
   answers server-rendered HTML without a session, key, CAPTCHA or browser.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An AWB the courier does not hold gets the search page again with nothing added. Recognition asks the
same lookup. A page for another account, the platform's default page, a browser check, a redirect or
a refused request keeps its failure kind.

## Notes

- The page is bound to Freeway Couriers by the account its search form posts to (`appcont=3401`),
  and to the whole AWB by the form's value. The page is titled `Freeway Couriers`; an account the
  platform no longer serves gets its default page, titled `Courier Manager`, which is not read as
  not found.
- Rows keep their wall clocks with no instant, as the page gives no zone. They are staged by the
  platform's status names and its couriers' shared wordings.

## Limitations

- No Freeway Couriers AWB is public. The found layout is read from the platform's other couriers,
  and the live check covers the request and the empty answer.
- The wordings of Freeway Couriers are not known; a row the shared rules do not stage leaves the
  stage to the platform's status.

## Numbers

No public page shows a Freeway Couriers AWB, so there is no rule. Detection never offers the
carrier: parcels reach it by an explicit carrier or a link to its tracker.

## Links

`Main?tracking=true&appcont=3401&awbno=<AWB>` opens one AWB, so the catalog links each AWB there and
reads such links only with this account's `appcont`.

## Testing

Set `FREEWAY_COURIERS_TRACKING_NUMBER` (and `FREEWAY_COURIERS_UNKNOWN_NUMBER` for the not-found
answer) outside the repository and run `npm run test:carriers:live -- carriers/freeway-couriers`.
