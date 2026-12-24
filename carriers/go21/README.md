# GO21

GO21 is a Philippine courier based in Muntinlupa. It delivers documents, bank cards and parcels for
companies across the country, from its sorting facility through local delivery stations.

## How it works

1. `direct`: one `POST https://www.go21.com.ph/tracking.data` with the form field `trackingNumber`. The
   tracking page is a React Router route, and this address returns what its form gets, as a
   turbo-stream. It needs no cookie, token, CAPTCHA or browser.
2. `retry`: the request once more when it fails to reach the site or hangs. The first try gets half of
   the budget.

- `milestoneData` lists the parcel's milestones, newest first, each with a sentence and a date. An empty
  list with `No Package found!` is not found; an empty list with another sentence is no history.
- The reply does not repeat the number asked, so only the request ties the two together.
- Recognition makes the same request.

## Notes

- A milestone's clock ends in `Z` but is the facility's wall clock: the page prints it as it stands. It
  stays `local_time`, read on the Philippines' one offset. A failed attempt has its day alone, and keeps
  its place in the list.
- The delivery names who took the parcel after a comma, as in `Shipment was successfully delivered to
  ultimate cnee, <name>`. The name goes to `signed_by` and leaves the sentence; `cnee` is the consignee.
- Every `Delivery attempt was unsuccessful due to …` is a failed attempt, whatever the reason. A sentence
  the map does not list falls to the shared wording rules.

## Limitations

- No places, expected delivery, weight or proof of delivery.
- The address without `www` does not answer.

## Numbers

No public page shows a GO21 number. The one shape its tracker is known to hold is twelve digits from 292,
which `go21-1` suggests at low confidence, since other carriers print twelve digits too. The adapter also
sends other numbers of letters and digits when a reader names GO21, as the tracker's form takes any text.

## Links

The tracking page reads no number from its address, so no link rule names a parcel.

## Testing

`npm run test:carriers:live -- carriers/go21`, with `GO21_TRACKING_NUMBER` and optionally
`GO21_UNKNOWN_NUMBER` set outside the repository.
