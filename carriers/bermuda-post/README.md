# Bermuda Post Office

Tracks the S10 items Bermuda Post Office holds, its own and those other posts send to Bermuda,
through its track-your-item page.

## How it works

1. `direct`: one `GET https://www.bermudapost.bm/track-your-item/?trackNumber=<code>`, the page the
   Track your item form opens. It needs no account, cookie, token or browser.
2. `retry`: a lookup that fails to reach the site, or hangs, is sent once more within the budget.
   The first try gets half of the budget.

- The page names the code it answers, which must be the whole code asked for. "No results found"
  under it is not found, for recognition too.
- A 429 is a rate limit, a bot check a challenge, and a redirect or a 404 a moved route.

## Notes

- A scan gives the scanning office's local clock, the IPS event name in English with its leg,
  and the office. The event name sets the stage, read by the IPS names La Poste Burkina Faso's
  map knows; a name it does not know is staged by the shared wording rules.
- The clock names no zone, and scans of the posting country carry that post's clock, so every
  scan keeps its wall clock.
- The next office under a scan is a plan, not a scan, and is not read.

## Limitations

- The tracker has no ETA, weight, service, sender, recipient, country or clock with an offset.
- The adapter takes only S10 codes with a valid check digit.
- Customs and delivery have not been seen live; the map reads their IPS event names.

## Numbers

Its items carry UPU S10 numbers ending `BM`, which postal detection reads. No public page shows
one, so there is no rule of its own.

## Links

The track-your-item page reads the code from `trackNumber`.

## Testing

`npm run test:carriers:live -- carriers/bermuda-post`, with `BERMUDA_POST_TRACKING_NUMBER` set
outside the repository. Optionally set `BERMUDA_POST_UNKNOWN_NUMBER` to check a code the tracker
does not hold.
