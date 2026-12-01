# Casella Express

Casella Express is a distribution company in New South Wales and the ACT. Its site is casellaexpress.com.au. Tracked through its portal on Transvirtual, the consignment
software behind its tracking.

## How it works

1. `direct`: one `GET https://portal.transvirtual.com/Track/31418/{number}`. 31418 is Casella Express's portal
   code, the portal whose page carries Casella Express's logo; the site does not name the code, and the page carries Casella Express's logo. It needs no cookie, token, key or
   browser. The page is the template [Blackhaul](../blackhaul/README.md)'s and
   [XFM](../xpress-freight-management/README.md)'s portals serve, and the reader in
   [`transvirtual.ts`](../vt-freight-express/transvirtual.ts) reads it: a heading with the current
   status, the consignment's details and the history table, oldest first.
2. `retry`: the request once more when it fails to reach the tracker or hangs.

- The page must be portal 31418's and its details must name the whole number asked.
- A number the tracker has no consignment for gets its empty search form with "Missing or
  incorrect tracking number", under an id that repeats the number. The software gives the same
  answer for consignments it has dropped, so it is inconclusive (`portal_not_found`), not a
  missing parcel.
- No recognition: the tracker never says a number is unknown.

## Notes

- Clocks, estimates and the fields left unread are the reader's, described in
  [Blackhaul's README](../blackhaul/README.md).
- Scans are staged by Blackhaul's map of Transvirtual's wordings, else by the shared rules.

## Limitations

- No Casella Express consignment is public. The found path rests on Blackhaul's synthetic page moved to
  Casella Express's portal, and its portal settings may show other fields or wordings. The live check covers
  the request and the empty form.

## Numbers

No public page shows a Casella Express consignment, so there is no rule. Detection never offers the carrier:
parcels reach it by an explicit carrier or a link to its tracker. The adapter sends six to thirty
letters and digits, as the other Transvirtual readers do.

## Links

`portal.transvirtual.com/Track/31418/` followed by the number opens one consignment, and so does
the same path on `mydel.info`, Transvirtual's short tracking address.

## Testing

```sh
npm run test:carriers:live -- carriers/casella-express
```

`CASELLA_EXPRESS_TRACKING_NUMBER`, set outside the repository, adds the found case;
`CASELLA_EXPRESS_UNKNOWN_NUMBER` replaces the made-up number.
