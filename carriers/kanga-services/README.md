# Kanga Services

Kanga Services is a family courier in Athens, Greece, with a service for biological samples and
international freight. Its site is kanga.gr. The adapter reads a voucher's status and history from
Kanga Services' own voucher search on web.kanga.gr.

## How it works

Its voucher search at `https://web.kanga.gr` runs on Pegasus Hermes, the Greek courier software
behind [TAS Courier](../tas-courier/README.md)'s search. The shared reader in
[pegasus.ts](../tas-courier/pegasus.ts) reads it with this courier's site and wordings:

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

- The tracking page on kanga.gr embeds another form of the software,
  `/pegasus/a_iframe/iframe_response.php`. It answers every voucher, invented ones included, with the
  same long list of statuses under the voucher asked, so the adapter does not ask it.
- The row must name the whole voucher asked, in the `Voucher` column; the status is in `Κατάσταση`.
- Statuses keep their Athens wall clocks without an offset. Kanga's wordings, mostly those of ACS
  Courier, which delivers outside its own network, are mapped in [statuses.json](statuses.json) as the
  site's embedded form shows them; then TAS Courier's wordings of the software's statuses, then the
  shared wording rules.
- The row names the sender and, once the parcel is delivered, who delivered it. It also shows the
  order number and the delivery's day and time, which are not read: the first is the sender's, and
  the delivery's scan has its clock.

## Limitations

- No Kanga Services voucher is public. The found layout is read from TAS Courier's public reply,
  and the live check covers the session, the request and the empty list.
- The list has no column for a partner's voucher, so a parcel ACS Courier delivers is not handed to
  the ACS Courier adapter and the result names no delivery carrier.

## Numbers

No public page shows a Kanga Services voucher or its layout, so there is no rule. Detection never
offers the carrier: parcels reach it by an explicit carrier or a link to its search. The adapter
asks for letters and digits with at least one digit.

## Links

The voucher search opens numbers from its `r18p01` parameter.

## Testing

```sh
npm run test:carriers:live -- carriers/kanga-services
```

The not-found check asks a made-up voucher unless `KANGA_SERVICES_UNKNOWN_NUMBER` names another.
`KANGA_SERVICES_TRACKING_NUMBER`, set outside the repository, adds a check of a found voucher.
