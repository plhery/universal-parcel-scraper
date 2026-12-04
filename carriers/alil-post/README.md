# Alil Post

Alil Post sends express parcels from Israel to Ukraine, the European Union, the United States, Canada,
Georgia, Moldova and other countries. Its site is alilpost.com.

## How it works

1. `direct`: `POST https://alilpost.com/api/tracking` with the JSON `{"number": {number}, "lang": "en", "scope": "ops"}`,
   as the site's waybill form sends it, with no cookie, token or CAPTCHA. The site answers with Alil Post's own steps
   and whether to ask the carriers. When it says so, a second post with `"scope": "carrier"` brings the scans of the
   carrier that took the parcel on.
2. `retry`: one more lookup when the first fails to reach the site or hangs. The first gets half of the budget.

## Notes

- The site asks the carriers once the parcel has left Israel, and also when Alil Post's records hold no order under
  the number. In that case the carriers answer for their own shipments under the number, which need not be Alil
  Post's: an invented number brought back unrelated Nova Poshta shipments. The adapter stops there and reads that as
  not found. An order without a step and without the carriers to ask has no history yet.
- When the site cannot get the carrier's scans it answers with an error sentence and HTTP 502, and the page shows Alil
  Post's steps alone. The adapter returns them as a partial history. Any other answer but HTTP 200 is the route failing.
- The page lists Alil Post's steps, then the carrier's, each in the order they happened. Rows give a message, a time,
  a country and a town; the adapter writes the town and country as the place. A wording the site gives twice over is
  kept once.
- Rows give no zone and are written in Israel and in the carrier's country: each keeps its wall clock in `local_time`.
- The adapter asks for English wording, as the English page does: the shared wording rules read no Hebrew. Rows take
  those rules; the page names no status of its own.

## Limitations

- No live sample is known: the found replies are synthetic, in the layout the page's script draws, and the format of
  Alil Post's own step times is not known. The live check covers the route and its not-found answer.
- The reply does not repeat the number, so the rows are taken as the number's. No delivery estimate, weight or name of
  the carrier.
- A carrier's number given for an Alil Post parcel, such as Nova Poshta's, is tracked with that carrier.

## Numbers

The form takes up to 64 characters. No public page shows an Alil Post waybill number, so there is no rule and detection
never offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter
takes 5 to 40 letters, digits and hyphens.

## Links

The form posts the number and answers in a panel of the page, so no address opens one shipment and the catalog gives
no tracking link.

## Testing

Set `ALIL_POST_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/alil-post`. The not-found check asks an invented number, or
`ALIL_POST_UNKNOWN_NUMBER` when set.
