# Maple Logistics

Maple Logistics (便利帶), run by 台灣便利物流, is a Taiwanese home-delivery carrier with its own stations across the
island; online shops such as PChome and momo ship with it. It hands some parcels on to another carrier, such as
T-CAT, under that carrier's number. Tracked through the lookup its tracking page makes.

## How it works

1. `direct`: one `POST https://www.25431010.tw/tracking` with the header `Next-Action: {id}` and the body
   `["{number}"]`, as the page calls its `checkHistory` server action. It needs no account, cookie, CAPTCHA or
   browser.
2. `action`: when the tracker no longer has the id, Next answers with `x-nextjs-action-not-found`, or with a page.
   The adapter then reads the page, takes its own script chunks and reads them from the last one back, eight at
   most and each with a size limit, until one binds an id to `checkHistory`, and asks once more with it. A page that
   binds no new id is a changed lookup, a schema error. A read id is tried first for six hours after it last
   answered.
3. `retry`: a lookup that fails to reach the tracker, or hangs, is sent once more within the budget.

- The reply is a React Server Components stream whose row 0 names the row holding the result: `barcode12`, the
  parcel's twelve-digit barcode, and `history`, its steps. The barcode must be the number asked, or the number
  asked followed by a check digit.
- A 403 or a browser check is a challenge, a 429 a rate limit, and a redirect, a 404, a 405, a 410 or a 5xx
  without an error row a moved or unavailable lookup.

## Notes

- Every visitor's page carries the same action id, which changes with each build. The chunk that builds it with
  `createServerReference` can register other actions; only the id bound to `checkHistory` is taken.
- Each step's `record_at` carries Taiwan's offset, so steps are instants, newest first. Steps at the same instant
  keep the reply's order, the later one first.
- After a hand-off a step names the other carrier in `outsource_company` and its number in `barcode`. The company
  becomes the delivery carrier when its name is a catalog carrier's and that carrier's rules fit the number.

## Limitations

- An unknown number, one whose check digit fails, and a fault all make the action throw: the reply holds only an
  error digest, with HTTP 500. The adapter reads that as inconclusive, never as not found, and declares no
  recognition.
- No location, ETA, weight, service, names, address or proof of delivery.

## Numbers

Its older waybills print ten digits (宅配單號), whose barcode adds a leading `0` and a check digit; newer barcodes
are twelve digits that start with other digits. Each of the first eleven digits is multiplied by 7, 9, 1, 2, 3, 4,
5, 6, 7, 8 and 9 in turn, each product keeps its last digit, and the check digit is the last digit of their sum.
The tracker takes the barcode with or without its check digit. Bare ten, eleven and twelve digits are shared by
many carriers, so there is no detection rule. The samples and their sources are in [`numbers.json`](numbers.json).

## Links

Its tracker has no address for a single number, so no link names it.

## Testing

`npm run test:carriers:live -- carriers/maple-logistics`, with `MAPLE_LOGISTICS_TRACKING_NUMBER` set outside the
repository.
