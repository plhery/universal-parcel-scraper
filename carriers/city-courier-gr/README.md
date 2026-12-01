# City Courier

City Courier, formerly City Delivery, is a courier in Heraklion, Crete, Greece, with a partner
network in Crete, Athens and Thessaloniki. Its site is citycourier.gr. The adapter reads a voucher's
status and history from City Courier's own voucher search.

## How it works

Its voucher search at `https://www.citycourier.gr` runs on Pegasus Hermes, the Greek courier
software behind [TAS Courier](../tas-courier/README.md)'s search. The shared reader in
[pegasus.ts](../tas-courier/pegasus.ts) reads it with this courier's site and column titles:

1. `direct`: `/pegasus/courier04/search00.php?pcode=SEARCHVOUCHER&r18p01=<voucher>` opens a PHP
   session, and in that session
   `/pegasus/courier04/result.php?add_event=1&r18p01=<voucher>&having=1` returns the list the page
   loads into itself: a row for the voucher, then its statuses, oldest first, each with its time and
   day. No key, CAPTCHA or browser.
2. `retry`: the same read once more after a request fails to reach the search or hangs.

A voucher the search does not find gets the column headings alone, which the adapter reads as
inconclusive (`portal_not_found`), not as not found. Without the session the list's address returns
the site's page, also inconclusive. A browser check, a refusal or another page keeps its failure
kind.

## Notes

- The row must name the whole voucher asked, in the `Αρ. αποστολής` column; the status is in
  `Κατάσταση`.
- Statuses keep their Athens wall clocks without an offset. They are staged by TAS Courier's
  wordings of the software's statuses, else by the shared wording rules.
- The row also shows the order number and the partner's waybill when another courier delivers. None
  is read: the partner's voucher does not say which courier issued it, and the rest is personal or
  repeats the status.
- An estimated delivery date is named in `unread_estimates` when a reply fills it: its layout is not
  known yet.

## Limitations

- No City Courier voucher is public. The found layout is read from TAS Courier's public reply with
  this courier's column titles, and the live check covers the session, the request and the empty
  list.
- City Courier's wordings are not known; a status neither TAS Courier's map nor the shared rules
  stage leaves the stage to the newest status that has one.

## Numbers

No public page shows a City Courier voucher or its layout, so there is no rule. Detection never
offers the carrier: parcels reach it by an explicit carrier or a link to its search. The adapter
asks for letters and digits with at least one digit.

## Links

The voucher search opens numbers from its `r18p01` parameter.

## Testing

```sh
npm run test:carriers:live -- carriers/city-courier-gr
```

The not-found check asks a made-up voucher unless `CITY_COURIER_GR_UNKNOWN_NUMBER` names another.
`CITY_COURIER_GR_TRACKING_NUMBER`, set outside the repository, adds a check of a found voucher.
