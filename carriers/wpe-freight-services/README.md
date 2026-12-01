# WPE Freight Services

WPE Freight Services is a privately owned Australian freight company, founded in 1995. It runs next-day road freight in New South Wales and along the East Coast. Its site is wpe.com.au. Tracked through its portal on Transvirtual, the consignment
software behind its tracking.

## How it works

1. `direct`: one `GET https://portal.transvirtual.com/Track/67960/{number}`. 67960 is WPE's portal
   code, the one its home page gives Transvirtual's tracking widget, and the page carries WPE's logo. It needs no cookie, token, key or
   browser. The page is the template [Blackhaul](../blackhaul/README.md)'s and
   [XFM](../xpress-freight-management/README.md)'s portals serve, and the reader in
   [`transvirtual.ts`](../vt-freight-express/transvirtual.ts) reads it: a heading with the current
   status, the consignment's details and the history table, oldest first.
2. `retry`: the request once more when it fails to reach the tracker or hangs.

- The page must be portal 67960's and its details must name the whole number asked.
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

- No WPE consignment is public. The found path rests on Blackhaul's synthetic page moved to
  WPE's portal, and its portal settings may show other fields or wordings. The live check covers
  the request and the empty form.

## Numbers

No public page shows a WPE consignment, so there is no rule. Detection never offers the carrier:
parcels reach it by an explicit carrier or a link to its tracker. The adapter sends six to thirty
letters and digits, as the other Transvirtual readers do.

## Links

`portal.transvirtual.com/Track/67960/` followed by the number opens one consignment, and so does
the same path on `mydel.info`, Transvirtual's short tracking address.

## Testing

```sh
npm run test:carriers:live -- carriers/wpe-freight-services
```

`WPE_FREIGHT_SERVICES_TRACKING_NUMBER`, set outside the repository, adds the found case;
`WPE_FREIGHT_SERVICES_UNKNOWN_NUMBER` replaces the made-up number.
