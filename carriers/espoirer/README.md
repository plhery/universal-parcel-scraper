# ESPOIRER

ESPOIRER parcels are tracked on its own tracking page.

ESPOIRER (株式会社エスポリア) clears and delivers cross-border online orders in Japan, AliExpress
parcels among them, as エスポ便. Its site is espoirer.com.

## Numbers

Guides describe its numbers as E and eleven digits, but only with made-up examples, so there is
no rule. The adapter takes 6 to 30 letters and digits, without the hyphens and underscores the
page strips.

## How it works

1. `direct`: posts `{ "hawbNoList": [number] }` to `www.console.espoirer.com/prod/other/status`,
   as the tracking page at `console.espoirer.com/express-tracking` does, without a session, key or
   CAPTCHA. The page sends several numbers at once; the adapter sends one.
2. `retry`: a lookup that fails to reach the tracker, or hangs, is sent once more.

The reply has a record per number it holds and none for an unknown one, which is not found. A
reply with an error code or a record for another number is inconclusive; HTTP 429 is a rate
limit, another HTTP answer an unavailable tracker.

## Notes

- A record gives the times of its customs steps, and of an export line's steps, then the delivery
  company's rows, each a status code and a time. The page shows each code by its label and leaves
  out code 5; `statuses.json` holds the labels of its Japanese page.
- Times without an offset keep their wall clock. An estimated departure or arrival still ahead is
  left out.
- Rows carry phones, a signer and a failure reason, and the record the recipient's address: none
  are read. No row names a place.
- Once ESPOIRER hands the parcel over, the record names the delivery company and its number. Those
  of Sagawa, Yamato, Japan Post and USPS are returned as the delivery carrier and its number; the
  adapter asks none of them.
- No public number is known, so the found reply is synthetic, in the layout the page's script reads.

## Links

The tracking page takes numbers typed into its form; there are no tracking links.

## Testing

Set `ESPOIRER_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/espoirer`. The not-found check asks an invented number, or
`ESPOIRER_UNKNOWN_NUMBER` when set.
