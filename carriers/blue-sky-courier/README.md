# Blue Sky Courier

Tracks Blue Sky Courier's domestic dockets in India.

Blue Sky Courier is an Indian express courier with its own network of branches and hubs. Its site,
blueskycourier.co.in, redirects to pages hosted by its software vendor, Authorcode Software, whose
tracking page the adapter reads.

## How it works

The site's tracking box opens `blueskyweb/Tracking.html?awb=<number>`, which frames the vendor's
ASP.NET tracker. The adapter asks that tracker directly:

1. `direct`: one GET of `authorcodesoftware.in/bluesky/mastertracking.aspx?AWB=<number>`.
2. `retry`: the same request once more when the first fails to reach the tracker or hangs.

The page must name the requested docket, in its hidden field and in its heading. "No Details found!"
under the requested docket reads as not found. A redirect, an error page, a challenge or a page in
another layout never reads as not found.

## Notes

- The tracker is the vendor's older template. [Air Star Xpress](../air-star-xpress/README.md), on the
  same host, uses a newer one with another layout, so no code is shared.
- Rows carry a day without a time or zone, and keep it as their local day. The booking date and the
  status it was booked with head the page and become the oldest row.
- The three wordings the tracker writes (booked in, received in, forwarded to a city) are mapped; any
  other wording is staged by the shared wording rules, and none is left as a guess.
- The found layout was seen on the live tracker; the found fixture is invented in it, because no
  docket of the carrier's is public.

## Limitations

- The origin and destination cities and the proof of delivery are not kept.

## Numbers

No public page shows one of its docket numbers, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal provider's
carrier name.

## Links

The site's tracking page opens a docket from its `awb` parameter, and the vendor's tracker from `AWB`.

## Testing

Set `BLUE_SKY_COURIER_TRACKING_NUMBER` (and `BLUE_SKY_COURIER_UNKNOWN_NUMBER` for the not-found answer)
outside the repository and run `npm run test:carriers:live -- carriers/blue-sky-courier`.
