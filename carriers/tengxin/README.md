# TENGXIN

Tracks orders of TENGXIN (浙江腾信国际物流, 腾信物流), a Zhejiang forwarder of sea, air and express lines to the
United States, with FBA delivery and its own overseas warehouse. The tracking page on txfba.com posts its numbers to
the company's own `getOrderTrackDetailList` lookup on interface.txfba.com.

## How it works

1. `direct`: one POST of `{"billNoList": [<number>]}` to the lookup, which answers JSON. Each order found is an
   entry of `data` with its `billNo` and `trackList`, whose rows carry the step's label (`trackName`), its wording
   in Chinese and English, its place and its time, beside the order's numbers and `status`. An unknown number gets
   `code` 200 with an empty `data`.
2. `retry`: the same request once more after it fails to reach the site or hangs.

The lookup needs no session, cookie or account. Its gateway routes the request only with the `ownersystem` header
the page's client adds to every call, and answers HTTP 404 without it. Recognition asks the same lookup.

## Notes

- The lookup also matches numbers against other fields of orders: a bare digit brings back dozens of other
  customers' orders. The adapter asks only numbers of six to forty letters and digits, reads an order only when its
  `billNo`, or the transfer number (`billTrackNo`) its rows carry, is the whole number asked, and treats a reply
  holding only other orders as indeterminate. No such reply was kept.
- No order has been kept as a sample. The found reply is read in the layout the page's script reads, and the
  status map holds the row labels and order status seen on the tracker.
- The newest row's label stages the parcel: the order's `status` repeats on every row and can lag behind it, so it
  is used only when no row is staged.
- The page labels `recipientCountry` the recipient's country and `billTrackNo` the transfer number, the one the last
  courier delivers under; both are read off the first row, as the page does. The reply doesn't name that courier.
- Rows show their English wording when they have one, as the page does. They keep their wall clock: the lookup
  writes no zone.
- `code` other than 200, such as the empty-request answer, is a failed lookup, never not found.

## Limitations

- No delivery estimate, weight or service name.

## Numbers

No public page shows a TENGXIN number, so there is no rule and the corpus holds no sample. Detection never offers
the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking page reads no number from its address, so the portal link opens it with its empty box.

## Testing

Set `TENGXIN_TRACKING_NUMBER` (and `TENGXIN_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/tengxin`.
