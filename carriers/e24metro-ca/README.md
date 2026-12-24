# Metro Supply Chain

Metro Supply Chain, a Montreal logistics company, delivers parcels and large items for Canadian
retailers. Its site is metroscg.com; its parcels are tracked on FarEye, a delivery management platform,
at `tracking-ca.fareye.co`, under Metro's logo. Its home delivery service was called E24, the name
the carrier id and older notices keep.

## Numbers

A number is six and eight hexadecimal digits joined by a dash. The tracker finds a parcel only by
that exact form in capitals; the adapter takes the digits with or without the dash, in either case, and
writes them so. Other hexadecimal ids share the shape, so detection only suggests Metro for fourteen
hexadecimal digits with at least two letters, and recognition asks Metro for a lookup in Canada, elsewhere
only once the others have missed (`servedCountriesOnly`). Written without the dash, a number with fewer
letters reads as a shipper's reference, a letter and digits, or as any fourteen-digit number, so no rule
takes it.
The samples and their sources are in [`numbers.json`](numbers.json).

## Retrieval

1. `direct`: the two requests the public search page makes, without a session or cookie.
   - `GET https://tracking-ca.fareye.co/app/rest/get_universal_tracking_url?encodedString={key}&param1={number}&settingType=BASIC&language=en`
     finds the parcel. `{key}` is the `encodedString` of the public search page, the same for every
     visitor; FarEye refuses a search without one. The reply lists the parcel's tracking page in each
     language the tracker offers, or says `NO URL FOUND`.
   - `GET https://tracking-ca.fareye.co/app/rest/get_last_mile_and_status_details?url={token}&isReturn=false&isMultiShipment=false&universalTracking=true`
     reads the statuses of the first page, as the search page opens it. `{token}` is that page's query.
2. `retry`: a read that fails to reach the tracker, or hangs, is sent once more within the budget.
   The first try gets half of it.

`NO URL FOUND` is the only not-found answer. Every status repeats the number, and the adapter keeps the
reply only for the number asked. A refusal or a browser check is a challenge, a 503 maintenance, an
HTTP 400 for the token leaves the answer open, a redirect or a missing route a moved tracker, and
anything else a changed reply.

The requests and the reply's reading are in [`fareye.ts`](fareye.ts), which [Movicarga](../movicarga/README.md)
shares with its own key.

## Status

Statuses carry wording only. The tracking page words them in English, in French, or in both joined by a
slash, as the link the search gives first is set; each wording is staged whole, and a bilingual one the
map has not seen by its halves when they agree. The newest staged status sets the parcel's stage.

## Clocks

Every status gives its clock in UTC, which the page shows with " UTC", and the carrier's own clock. The adapter
keeps the UTC one, to the second.

## Privacy

The reply's feedback block holds the delivery photos. The adapter reads only who took a delivered parcel
from it, which the page shows under "Delivered to", and leaves out the remarks and the internal ids.

## Limitations

- FarEye drops a parcel some months after its delivery; the search then answers `NO URL FOUND`.
- Statuses carry no place, and the ETA the page may show is named as unread, not read.
- The search key reaches other FarEye Canada merchants' parcels of the same shape; the statuses' wording
  is Metro's.

## Links

The public search page takes the number in its query, so the portal link opens the parcel's page.
Retailers' notices link a parcel's own page by its token, which names no number.

## Testing

```sh
npm run test:carriers:live -- carriers/e24metro-ca
```

It looks up a synthetic unknown number, and the parcel `E24_TRACKING_NUMBER` names when it is set
outside the repository: the tracker drops a parcel some weeks after its delivery, so the public
samples in `numbers.json` are no longer found. `E24_UNKNOWN_NUMBER` replaces the unknown number.
