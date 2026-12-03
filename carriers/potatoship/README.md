# PotatoShip

PotatoShip (小薯物流, Potato Group Company Limited) is a Hong Kong parcel consolidation service: parcels gathered in
its Hong Kong, mainland and Japanese warehouses are flown to the United Kingdom, Australia, Canada and other countries
and handed to a local carrier there. Its tracker is trackorder.potatoship.com.

## How it works

1. `direct`: one `GET` of the Google Apps Script web app the tracking page asks, `…/exec?order={number}`. Google
   answers with a redirect to the script's output on `script.googleusercontent.com`, which is read next; a redirect
   anywhere else is refused.
2. `retry`: one more lookup when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- Only `{"ok":false,"error":"NOT_FOUND"}` is not found; another refusal is not. The order in the answer must be the
  one asked.
- Rows are the order's stage codes with the page's wording for them, each on the day the page shows; the system gives
  no time of day. The order's own stage leads.
- Once the order is in customs, the page names the local carrier and its number: the carrier is reported as the
  delivering carrier when the catalog knows its name, with its number.

## Limitations

- No PotatoShip order has been seen found under a public number: the found reply is read in the layout of the page's
  own demo data. The live check covers the route and its not-found answer.
- An order still in processing has no rows and reads as listed without a history.

## Numbers

Order numbers are letters followed by digits, as the page's own example shows. No public page shows one, so there is
no rule and detection never offers the carrier.

## Testing

Set `POTATOSHIP_TRACKING_NUMBER` (and `POTATOSHIP_UNKNOWN_NUMBER` for the not-found answer) outside the repository and
run `npm run test:carriers:live -- carriers/potatoship`.
