# Haolaiyun

Haolaiyun (好来运, hlyex.com) is a freight and parcel network run from Guangzhou through branches
across China. Tracked through the service its site's 货件跟踪 page asks.

## How it works

1. `direct`: one `POST https://dmcapi.hlyex.net/api/Logistics/getByAwbno?Awbno={number}` with an
   empty JSON object, as the page sends it. It needs no token, cookie, account or browser. The reply
   lists the waybill's rows, newest first.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half
   of the budget, so the retry fits in the rest.

- `State` true with an empty list is the service's answer for a number it holds nothing under.
  `State` false is inconclusive; a row for another waybill, a page in place of JSON or a non-200 reply
  is a failure, never not found.

## Notes

- The site's waybill details page and its customer pages ask other routes that need a login or the
  recipient's phone. The tracking route needs neither and is the one read.
- The reply states no zone, so each row keeps its wall clock alone.
- Each row's kind (`StateType`) is its code, which `statuses.json` stages; a kind it has not seen is
  staged by the row's sentence through the shared wording rules. The branch that wrote the row is its
  place.
- A delivered row names its signer (`SignName`), who is `signed_by`. The staff who entered a row are never
  read. A bracket or clause of a sentence that names a person or gives a phone is left out. The waybill asked,
  which the collection row repeats, stays.
- The signature image the page offers for a delivered waybill is not read.

## Limitations

- No delivery estimate, weight, service, sender or recipient's address.
- No tracking link: the site answers 404 for any path but its home page, and its 货件跟踪 page is the
  home page's `#/logistics` route, where the catalog sends searches.

## Numbers

The public sample is Kuaidi100's test number, twelve digits starting with 1, a shape other carriers'
numbers share. No detection rule offers Haolaiyun and the adapter answers explicit selection. The
sample and its source are in [`numbers.json`](numbers.json).

## Testing

`npm run test:carriers:live -- carriers/hlyex` tracks Kuaidi100's test number, or the number in
`HLYEX_TRACKING_NUMBER`, and checks an invented number, or the one in `HLYEX_UNKNOWN_NUMBER`, reads as
not found.
