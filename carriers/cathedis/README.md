# Cathedis

Cathedis is a Moroccan delivery company for online shops. It delivers the next day to more than 600
towns and cities across Morocco, collects cash on delivery, and handles storage, returns and
exchanges. Its site is cathedis.ma.

## How it works

1. `direct`: one `GET https://www.cathedis.ma/api/tracking/{number}/`, as the site's tracking page sends it, with no
   cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- The service answers `{"kind":"notFound"}` for a number Cathedis does not hold: only that is not found. The page shows
  any other answer as an error, and the adapter reads it as inconclusive.
- A found parcel lists its steps oldest first, each with a status code, a city and a date. The page names each code in
  French, Arabic or English and lists the steps newest first; the adapter writes the French names and stages the codes
  by them (`statuses.json`). The cash paid back after a delivery moves nothing and keeps the delivery. A code the page
  does not name keeps its own words, read by the shared rules.
- The page reads each date as an instant and writes it on Casablanca's clock. A date with an offset is an instant; one
  without keeps its wall clock in `local_time`.

## Limitations

- No public number of a known parcel is known: the found reply is synthetic, in the layout the page's script draws. The
  live check covers the route and its not-found answer.
- The reply does not repeat the number, so the parcel is taken as the number's. No delivery estimate, weight, recipient
  or proof of delivery.

## Numbers

The page takes LD and digits, or digits alone, up to 15 of them, and asks for eleven characters; its example is LD and
nine digits. One example does not show how its numbers are built, and other carriers' rules read two letters and nine
digits, so there is no rule and detection never offers the carrier: parcels reach it by an explicit carrier or a
universal provider's carrier name.

## Links

The tracking page opens a number from its `code` parameter, under `/fr/suivi/`, `/ar/suivi/` or `/en/suivi/`, and draws
the reply the adapter reads. The older shipment page takes it as `track_number` and sends it on to the tracking page.

## Testing

Set `CATHEDIS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/cathedis`. The not-found check asks an invented number, or
`CATHEDIS_UNKNOWN_NUMBER` when set.
