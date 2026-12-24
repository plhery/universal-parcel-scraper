# ID Express

ID Express runs its own parcel network across Indonesia. Tracked through the lookups its tracker
page at `www.idexpress.com/lacak-paket` makes, with the last four digits of the recipient's or
sender's phone that its tracker asks for.

## How it works

1. `direct`: with the phone digits, one
   `GET https://rest.idexpress.com/client/overt/track/attest/web/<waybill>,<digits>` with the
   page's `X-Platform-Type` and `Accept-Language` headers. The JSON reply lists the waybill's
   record in `data` and its scans in `scanLineVOS`. When it refuses, or without digits, the page's
   check `GET …/client/overt/track/validate/<waybill>` follows, which needs no phone and lists the
   waybill as `valid` or `invalid`.
2. `retry`: the same once more after a request that does not reach the site or times out.

- The digits come from the optional `phoneDigits` input, which the catalog offers for this
  carrier. Without them the adapter asks the check alone. A `valid` waybill is
  `input_required` with the reason `parcel_found`: ID Express holds it, and other sources are
  asked without the digits. The check costs one request and tells a parcel ID Express holds from
  one it does not show, which asking for the digits before any request could not.
- For a waybill the check lists as `invalid`, the lookup says so itself, with HTTP 400 and the
  check's sentence ("Waybill yang tidak ditampilkan…"), whatever the digits. Its other HTTP 400,
  "pastikan input sudah sesuai", names no cause, so the check follows it: refused digits for a
  `valid` waybill are `input_required` with the reason `phone_digits_mismatch`.
- `invalid` is inconclusive (`portal_not_found`), not not-found: ID Express says alike that the
  waybill is unknown or that it finished and passed ID Express's tracking window.
- Recognition asks the check: `valid` is known, without a last scan.
- A 404 or a redirect is a moved route, a page in place of JSON a challenge, and a refusal
  naming too many requests a rate limit.
- Any waybill the reply names must be the one asked.
- The adapter takes no route that skips the phone check.

## Notes

- A scan's description is the page's sentence for its `operationType`, without the couriers and
  signers it names: the round's courier, with the phone written after the name, and who signed for
  a delivery have their own fields. The sender's name and the recipient's name, district and city
  are read too. The scan's location is the scanning branch. The page leaves other operation types
  without a label, and the adapter leaves them out. `statuses.json` maps the types.
- The page sends its visitor's zone in a `Timezone` header and shows `recordTime` as it comes;
  the app reads `recordTime` as UTC and shows it in western Indonesian time. The adapter sends
  `GMT+0000`, reads each clock as UTC and gives the instant at `+07:00`.

## Limitations

- The reply's shape comes from the page's code and its sample reply, and the clock zone from
  the page and the app, until a lookup with a reader's digits confirms them.
- No ETA or weight.
- A finished waybill past the tracking window has no history here.
- A history longer than 100 scans keeps the newest 100.

## Numbers

ID Express waybills are `ID`, a letter and twelve or thirteen digits; complaints, ID Express's
own replies and lookups on its tracker show the `IDE`, `IDM`, `IDP`, `IDS` and `IDV` prefixes,
`IDV` for a return. Rule `idexpress-1` claims the layout with high confidence, except `IDA` and
twelve digits, which SGH Global Japan's air waybills from Los Angeles use. The tracker also
takes Tokopedia order numbers starting `TKP8` and Tokopedia booking codes starting `TKP01-`,
which other couriers on Tokopedia track too, so no rule claims them.

## Links

ID Express's site sends a search to `www.idexpress.com/lacak-paket?waybillNo={number}`, which
takes several numbers separated by commas; the library reads the number from that address.

## Testing

`npm run test:carriers:live -- carriers/idexpress`, with `IDEXPRESS_TRACKING_NUMBER` and
`IDEXPRESS_PHONE_DIGITS` set outside the repository. Without the digits it runs the control:
the check, and made-up digits refused.
