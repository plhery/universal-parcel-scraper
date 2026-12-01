# Athens One Courier

Athens One Courier is a same-day courier in Athens, Greece. Its voucher search is its only site, at
ao.e-anaptixi.gr. The adapter reads a voucher's status and history from Athens One Courier's own
voucher search.

## How it works

Its voucher search at `https://ao.e-anaptixi.gr` runs on Pegasus Hermes, the Greek courier software
behind [TAS Courier](../tas-courier/README.md)'s search. The shared reader in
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

- The row must name the whole voucher asked, in the `Voucher` column; the status is in `Κατάσταση`.
- Statuses keep their Athens wall clocks without an offset. They are staged by TAS Courier's
  wordings of the software's statuses, else by the shared wording rules.
- The row also shows the order number, the sender and the recipient. None is read: they are personal
  or say nothing of where the parcel is.

## Limitations

- No Athens One Courier voucher is public. The found layout is read from TAS Courier's public reply
  with this courier's column titles, and the live check covers the session, the request and the
  empty list.
- Athens One Courier's wordings are not known; a status neither TAS Courier's map nor the shared
  rules stage leaves the stage to the newest status that has one.

## Numbers

No public page shows an Athens One Courier voucher or its layout, so there is no rule. Detection
never offers the carrier: parcels reach it by an explicit carrier or a link to its search. The
adapter asks for letters and digits with at least one digit.

## Links

The voucher search opens numbers from its `r18p01` parameter.

## Testing

```sh
npm run test:carriers:live -- carriers/athens-one-courier
```

The not-found check asks a made-up voucher unless `ATHENS_ONE_COURIER_UNKNOWN_NUMBER` names another.
`ATHENS_ONE_COURIER_TRACKING_NUMBER`, set outside the repository, adds a check of a found voucher.
