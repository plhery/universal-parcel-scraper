# Ghapex Courier

Ghapex Courier orders are tracked on its own tracking page.

Ghapex Courier, formerly Apex Courier, is a Ghanaian courier founded in 2020 in Accra. It delivers
same-day and next-day by motorbike, with cash on delivery, from sorting centres in Accra and
Kumasi, and runs e-commerce fulfilment.

## Numbers

No public page shows a Ghapex reference, so there is no rule. The adapter takes 4 to 40 letters,
digits and hyphens, and keeps their letter case.

## How it works

1. `direct`: asks `stagingprime.ghapex.com/api/ghp/track/<reference>`, the service the tracking
   page at `ghapex.com/public-tracking` asks, without a key, session or CAPTCHA.
2. `retry`: a lookup that fails to reach the tracker, or hangs, is sent once more.

The tracker compares references with their letter case, so the page asks several spellings until
one is found. The adapter asks the reference as typed and without hyphens, each as typed, in upper
case and in lower case; it is not found only when the tracker answers HTTP 404 `not_found` for
all of them. The page then tries every letter case of the shortest spelling, up to 256 requests;
the adapter does not.

A reply for another reference, or an empty one, is inconclusive. HTTP 429 is a rate limit, a block
page a challenge and another HTTP answer an unavailable tracker.

## Notes

- An order gives its status and its logs, each a free-text event and a time. The status gives the
  stage; `statuses.json` holds the statuses the page's progress bar knows. The events keep their
  words without a stage of their own.
- Times are instants, in seconds.
- The sender's and the receiver's names and the receiver's place are read. The receiver's phone and
  the staff member who wrote each log are not. No log names a place.
- No public reference is known, so the found reply is synthetic, in the layout the page's script
  reads. The service's host is named for staging, but it is the one the public page asks.

## Links

The tracking page takes the reference from the home page's form, not from its address, so the
catalog sends people to it.

## Testing

Set `GHAPEX_TRACKING_NUMBER` outside the repository for a found order and run
`npm run test:carriers:live -- carriers/ghapex`. The not-found check asks an invented reference, or
`GHAPEX_UNKNOWN_NUMBER` when set.
