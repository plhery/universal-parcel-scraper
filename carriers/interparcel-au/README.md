# Interparcel Australia

Interparcel's Australian site books parcels with couriers such as Couriers Please and StarTrack
and gives each booking its own reference, AU and ten digits. Tracked through its tracking page,
which is the same page as [Interparcel UK](../interparcel-uk/README.md)'s.

## How it works

1. `direct`: one `GET https://au.interparcel.com/tracking/{reference}`, with that page as its
   `Referer`, without which the site shows the empty track form, as on Interparcel UK.
2. `retry`: one more request when the first fails to reach the site or hangs.
3. `trawl`: Cloudflare answers some direct requests with a managed challenge. After that challenge,
   the configured browser service's Interparcel helper opens the same address and has the page
   request it again with its referrer, as on Interparcel UK.

- A reference the site shows nothing for gets the empty track form with the reference in its box,
  as on Interparcel UK: `indeterminate` (`portal_not_found`).

## Notes

- The page, its reading and its status letters are Interparcel UK's: see its README and
  [interparcel.ts](../interparcel-uk/interparcel.ts). This site answers only for its own
  references.
- Rows keep their wall clocks as `local_time` alone, as the page gives no zone.

## Limitations

- No delivery estimate, weight or recipient. The courier's own tracking number is not kept.
- The site shows none of the public samples, so the reading of a parcel's page is checked against
  the saved pages in [`fixtures`](fixtures) only.
- Other carriers use two letters and ten digits, so no rule claims the shape. Select Interparcel
  Australia or paste its tracking link.

## Testing

`npm run test:carriers:live -- carriers/interparcel-au`, with `FLARESOLVERR_URL`,
`INTERPARCEL_AU_TRACKING_NUMBER` and optionally `INTERPARCEL_AU_UNKNOWN_NUMBER` set outside the
repository.
