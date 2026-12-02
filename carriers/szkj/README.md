# Suzhen Technology

Suzhen Technology (速臻科技) is a Shenzhen cross-border forwarder. Its site is szkj18.com, whose tracking page is
`www.szkj18.com/hwc_track.php`.

## How it works

1. `direct`: one `POST http://www.szkj18.com/hwc_track.php` with `act=sreach`, `info={number}` and `info_type=0`, its
   物流跟踪 tab, as the tracking page asks it, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- `error` 1 with no message and no group is the answer for a number the firm holds no route under; the page shows its
  empty notice. Any other error is an unfinished lookup.
- The reply groups rows by waybill, each row naming the waybill and its reference number. Only the group of the
  number asked, as either, is read, and a reply without it is refused.
- Rows are read as the page reads them: newest first, each with its wall clock and text. A waybill whose rows carry no
  text is listed without a history.

## Limitations

- No Suzhen Technology parcel has been seen found under a public number: the found reply is read as the tracking page
  reads it, and rows are staged by the shared wording rules. The live check covers the route and its not-found answer.
- No place, delivery estimate or weight. The site serves plain HTTP only, and the page takes the number from a form,
  so the catalog has no tracking link.

## Numbers

No public page shows a Suzhen Technology number, so there is no rule and detection never offers the carrier: parcels
reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and
hyphens.

## Testing

Set `SZKJ_TRACKING_NUMBER` (and `SZKJ_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/szkj`.
