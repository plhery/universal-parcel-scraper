# SJL Express

SJL Express parcels are tracked on its own tracker.

SJL Express (上海捷利货运有限公司), based in Shanghai, runs air lines for cross-border online
orders from China, notably to Taiwan and Korea. Its site is sjlexpress.com.

## Numbers

The tracker's placeholder gives SJL and nine digits as a layout, not a real number. No public
page shows one, so there is no rule.

## How it works

The tracking page asks `sjlexpress.com/api/searchs/captcha` for a picture code, which opens a session, and posts
`Num`, `CaptchaValue` and `lang` to `/api/searchs` in that session. The picture is an SVG whose characters are
text, so the adapter reads the code from it, left to right, without OCR or a browser.

- The reply lists an entry per number, which names it; only the entry for the whole number is read.
- A number the tracker does not hold gets one row without a time saying the parcel has not reached SJL (您的包裹我司暂时未收到,
  "your package has not been received"): not found.
- A code is good for one lookup: a spent or wrong one gets `code` 50, and the adapter asks one more picture
  before calling it a challenge. Another error, or an entry without `Success`, is inconclusive. HTTP 429 is a
  rate limit.

## Notes

- The page reads two layouts: the line carrier's rows (wording, city and time) and SJL's own (wording and time).
  Neither carries codes, so the shared wording rules stage them.
- Times come without a zone from lines between China, Taiwan, Korea and Japan, so they are kept as wall clocks.
- The rows' other fields (`Totalpic`, `Opcode`, `Signstatus`) are not read.
- No public number is known, so the found replies are synthetic, in the layouts the tracking page's script reads.

## Links

The tracker takes numbers typed into its form with the picture code, so there are no tracking links.

## Testing

Set `SJL_EXPRESS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/sjl-express`. The not-found check asks the page's example layout, or
`SJL_EXPRESS_UNKNOWN_NUMBER` when set.
