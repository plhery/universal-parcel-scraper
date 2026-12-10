# Un-line

Tracks parcels of Un-line (Global Un-line Express), a Hong Kong courier with offices in the United Arab Emirates and
the United Kingdom. Its tracking page, `NewTrack.asp` on www.un-line.com, posts its numbers to `tech_Track.asp` on
the same host.

## How it works

1. `direct`: one POST of the number as `WLYD`, as the page's form sends it, which answers an HTML page: a shipment
   summary with the number asked and its current status, then the scans, each with a place, a clock, an activity
   and a track number column. A number the tracker does not hold gets the summary with an empty status and a single
   row, "Invalid number / data not currently available", the only not-found.
2. `retry`: the same request once more after it fails to reach the site or hangs.

The tracker needs no session, cookie or CAPTCHA. Recognition asks the same lookup.

## Notes

- The site is used over plain HTTP: its HTTPS certificate is self-signed.
- The page states no charset; its own text is GB2312, read as GB18030.
- The page keeps an older copy of the summary in an HTML comment, so comments are dropped before reading. A page
  whose summary names another number is indeterminate.
- Scans keep their wall clock: the page writes no zone, and the scans happen at both ends of the line.
- Activities are staged by the carrier's map, else by the shared wording rules.

## Limitations

- The track number column was empty in every page seen, so the adapter does not read it, and no delivery partner
  is named.
- The form takes several numbers, one per line; the adapter asks for one.

## Numbers

Numbers seen are eight digits, a shape many carriers share, so no rule names Un-line: parcels reach it by an
explicit carrier or a universal provider's carrier name.

## Links

The tracker takes the number from a form, not its address, so no link names it.

## Testing

Set `UN_LINE_TRACKING_NUMBER` (and `UN_LINE_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/un-line`.
