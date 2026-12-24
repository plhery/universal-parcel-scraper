# AC Logistics

AC Logistics (澳辰（深圳）国际物流有限公司, Shenzhen) is a forwarder that runs air and express lines from
China, Australia among them. Its site, www.sz-ac56.com, has its own tracking page.

## How it works

1. `direct`: one GET with the parameter the tracking page at `https://www.sz-ac56.com/tracking.html`
   uses and no cookie, token or CAPTCHA: the number as `trackingNumbers` to
   `https://global.sz-ac56.com/tms-track/tracking/query`.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The reply is code 200 with a row per job the tracker holds: its job number, its references and its scans.
The adapter reads the row that names the number as its job number or one of its references. No rows, or
rows naming other numbers, is not found; any other code is a refusal, which is inconclusive. The page can
ask for several numbers at once, separated by spaces; the adapter asks for one and refuses input with
spaces or punctuation. No number layout is published, so it accepts what the tracker takes: 4 to 40
letters, digits, hyphens and underscores, with a digit.

The page's script names the same route on a bare address, `http://113.45.182.232:10090`, which a browser
refuses to call from the HTTPS page; the page then shows only the sample written into its script. The
adapter keeps the HTTPS host, which gives the same replies.

## Notes

- A scan's time is kept as its wall clock in `local_time`: the tracker states no zone, and scans come from
  China, Hong Kong and the destination.
- A scan's place is a country or city, kept as `location`. The job's destination is a country, by its English name.
- Scans are staged by the shared wording rules, on their bilingual words.

## Limitations

- No delivery estimate, weight or delivery carrier. The reply's own status names are not read.

## Testing

Set `AOCHEN_TRACKING_NUMBER` (and `AOCHEN_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/aochen-international`.
