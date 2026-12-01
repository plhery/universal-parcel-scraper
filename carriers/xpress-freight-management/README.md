# XFM

XFM, Xpress Freight Management Pty Ltd, is an Indigenous-owned Australian freight company. It
runs national road express, full trailer loads and warehousing from depots in Adelaide, Brisbane,
Cairns, Canberra, Darwin, Mackay, Melbourne, Perth, Rockhampton, Sydney and Townsville. Its site
is xfm.com.au. Tracked through its portal on Transvirtual, the consignment software behind its
tracking page.

## How it works

1. `direct`: one `GET https://portal.transvirtual.com/Track/33351/{number}`. 33351 is XFM's portal
   code, the one its tracking page gives Transvirtual's widget, and the page carries XFM's logo. It
   needs no cookie, token, key or browser. The page is the template
   [Blackhaul](../blackhaul/README.md)'s and [VT Freight Express](../vt-freight-express/README.md)'s
   trackers serve, and the reader in [`transvirtual.ts`](../vt-freight-express/transvirtual.ts)
   reads it: a heading with the current status, the consignment's details and the history table,
   oldest first.
2. `retry`: the request once more when it fails to reach the tracker or hangs.

- The page must be portal 33351's and its details must name the whole number asked.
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

- No XFM consignment is public: the one example an aggregator gives gets "Missing or incorrect". The
  found path rests on Blackhaul's synthetic page moved to XFM's portal, and XFM's portal settings
  may show other fields or wordings. The live check covers the request and the empty form.

## Numbers

The only public example is four letters and six digits, from an aggregator, and XFM's tracker does
not find it, so there is no rule. Detection never offers the carrier: parcels reach it by an
explicit carrier or a link to its tracker. The adapter sends six to thirty letters and digits, as
the other Transvirtual readers do.

## Links

`portal.transvirtual.com/Track/33351/` followed by the number opens one consignment, and so does
`xfm.com.au/xpress-track/?consignmentNumber=` followed by the number: the page's script fills the
widget from it and submits it. A `/track/` address with the same parameter answers 404.

## Testing

```sh
npm run test:carriers:live -- carriers/xpress-freight-management
```

`XPRESS_FREIGHT_MANAGEMENT_TRACKING_NUMBER`, set outside the repository, adds the found case;
`XPRESS_FREIGHT_MANAGEMENT_UNKNOWN_NUMBER` replaces the made-up number.
