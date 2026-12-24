# ICC Courier

ICC Courier (Intercity Courier) is a courier in Athens, Greece, with same-day and next-day delivery
in Attica, and delivery across Greece, to Cyprus and abroad. Its site is icccourier.gr.

## How it works

1. `direct`: one `GET https://icccourier.gr/api/voucher/search?voucher=<number>`, the request the tracking page makes
   for each number, upper case, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- Only HTTP 404 with `{"message":"Voucher not found"}` is not found. HTTP 429 is a rate limit; any other status but
  200 and a reply without `rows` or `orderGroups` are errors.
- A voucher's `rows` (checkpoints, oldest first) become scans, newest first, with the checkpoint as the place. The
  description ids the page's script names (created, delivered, handed to another courier, returned) are staged by
  id; other rows take the shared wording rules on their description. The page hides the time of an ICC row with
  description id 4, so that row keeps its day alone.
- `datetime` has the day and the time separated by a space, read as Athens' wall clock without an offset.
- `provider` names the courier that carries the voucher. `acs`, `elta` and `kronos` become the delivering carrier
  (ACS Courier, ELTA Courier, Kronos Express). The partner's own number is not in the reply.
- An order number comes back with its vouchers in `orderGroups`. An order of one voucher is read as that voucher; an
  order of several names no single parcel and is indeterminate.
- The delivery's row gives who took the parcel and a note, read as `signed_by` and `delivery_note`. Other rows'
  notes, the piece count and the summary's pickup and delivery points are not read.
- The reply does not repeat the number; the request names it.

## Limitations

- No ICC Courier parcel has been seen found: the found reply is read as the tracking page's script draws it, and the
  wording of each description id is unknown. The live check covers the route and its not-found answer.
- No weight or expected delivery.

## Numbers

No public page shows an ICC Courier number or its layout, so there is no rule and detection never offers the
carrier. The adapter takes 4 to 40 letters, digits and hyphens with a digit; the page takes up to five numbers at a
time, the adapter one.

## Links

The tracking page opens numbers from its `voucher` parameter, in Greek or under `/en/`.

## Testing

Set `ICC_COURIER_TRACKING_NUMBER` outside the repository for a found voucher (and `ICC_COURIER_UNKNOWN_NUMBER` to
replace the invented number) and run `npm run test:carriers:live -- carriers/icc-courier-gr`.
