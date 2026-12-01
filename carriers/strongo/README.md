# Strongo by KLG

Strongo is KLG Europe's home delivery of large and heavy goods in Romania, such as appliances,
furniture and building materials. Its AWBs are on its CourierManager tracker.

## How it works

Its tracker is its account, `appcont` 3070, on CourierManager's shared host,
`https://app.couriermanager.eu/cscourier/Main`. The shared CourierManager tracker in [24curier's
couriermanager.ts](../24curier/couriermanager.ts), described in [24curier's
README](../24curier/README.md), reads it with this account:

1. `direct`: `GET /cscourier/Main?tracking=true&appcont=3070&onlyCodes=false&awbno=<AWB>`, which
   answers server-rendered HTML without a session, key, CAPTCHA or browser.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An AWB the courier does not hold gets the search page again with nothing added. Recognition asks the
same lookup. A page for another account, the platform's default page, a browser check, a redirect or
a refused request keeps its failure kind.

## Notes

- The page is bound to Strongo by KLG by the account its search form posts to (`appcont=3070`), and
  to the whole AWB by the form's value. The page is titled `Strongo by KLG`; an account the platform
  no longer serves gets its default page, titled `Courier Manager`, which is not read as not found.
- Rows keep their wall clocks with no instant, as the page gives no zone. They are staged by the
  platform's status names and its couriers' shared wordings.

## Limitations

- No Strongo by KLG AWB is public. The found layout is read from the platform's other couriers, and
  the live check covers the request and the empty answer.
- The wordings of Strongo by KLG are not known; a row the shared rules do not stage leaves the stage
  to the platform's status.

## Numbers

No public page shows a Strongo by KLG AWB, so there is no rule. Detection never offers the carrier:
parcels reach it by an explicit carrier or a link to its tracker.

## Links

`Main?tracking=true&appcont=3070&awbno=<AWB>` opens one AWB, so the catalog links each AWB there and
reads such links only with this account's `appcont`.

## Testing

Set `STRONGO_TRACKING_NUMBER` (and `STRONGO_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/strongo`.
