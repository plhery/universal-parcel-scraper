# Somali Post

Tracks the S10 items Somali Post holds, mail sent to Somalia among them, through the lookup its
tracking page makes.

## How it works

1. `direct`: one `GET https://www.posta.so/api/track/<code>`, as posta.so's tracking page sends it
   once the code's check digit is right. It needs no account, cookie, token, key or browser.
2. `retry`: a lookup that fails to reach the site, or hangs, is sent once more within the budget.
   The first try gets half of the budget.

- The reply gives `trackingId`, `status` and `history`; the item code must be the whole code asked
  for. "Not Found" or "Pre-Arrival" without scans is the page's "No tracking update is available
  in Somalia yet". Every code the tracker holds no scan of gets it, unknown or not yet arrived, so
  it is inconclusive, and recognition settles nothing on it either.
- The page reads a 400 as a refused code, a 429 as too many lookups and a 503 as its upstream
  down, by the reply's `error`. A bot check is a challenge, and a redirect or a 404 a moved route.

## Notes

- A scan names its UPU event code (EMSEVT), its name, its place and its time. The code sets the
  stage, and a scan without a name takes the English name the page gives its code. A code the map
  does not know is staged by the shared wording rules. The code's explanation the page shows is a
  gloss of the code, not news of the item, so it is not read.
- A clock with a zone is an instant. A clock without one keeps its wall clock: the reply does not
  say whose it is, and scans of the sending post carry that post's.
- With no staged scan, `stateCode` 1 to 3 gives the item's overall state. The destination's
  country code becomes the destination; the origin is not read.

## Limitations

- The tracker has no ETA, weight, service, sender, recipient or signatory.
- No found reply has been seen live: the parser follows the page's script, and its fixtures are
  synthetic.

## Numbers

Its items carry UPU S10 numbers ending `SO`, which postal detection reads. No public page shows
one, so there is no rule of its own.

## Links

Its tracking page does not read a number from its address, so no link names it.

## Testing

`npm run test:carriers:live -- carriers/somali-post`, with `SOMALI_POST_TRACKING_NUMBER` set outside
the repository. Optionally set `SOMALI_POST_UNKNOWN_NUMBER` to check a code the tracker does not hold.
