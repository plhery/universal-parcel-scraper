# YUNWUJIE

Tracks shipments of YUNWUJIE (运无界), the cross-border logistics brand of 深圳市运无忧, a Shenzhen company of sea
freight, FBA and small-parcel lines to Europe and the Americas. The cargo tracking page on www.yunwuj.com asks two
lookups of the company's own customer API on customerapi.yunwuj.com, one per tab.

## How it works

1. `direct`: one GET of the freight tab's `tracking/getTrackInfo` lookup by order number (`type=1`). It answers
   `code` 10000 with one entry per order, whose `track` rows carry a wording and a time, and `code` 40000 with
   单号不存在 ("no such number") for a number it does not hold. Only that answer sends the number to the
   small-parcel tab's `sps/order/queryTracksByOrderId` lookup, which answers the rows themselves, or an empty
   `data` for a number it does not hold.
2. `retry`: the same requests once more after one fails to reach the site or hangs.

Neither lookup needs a session, cookie or account. Recognition asks the same lookups.

## Notes

- The freight tab can also ask by the company's own number or the FBA shipment id, but those types match parts of
  numbers and bring back other customers' orders, so they are never asked. Order numbers are matched whole, and the
  adapter reads an entry only when its `orderNumber` is the whole number asked.
- A number is not found only when both lookups answer it as unknown. Any other answer from the freight lookup,
  such as a different `code` or 40000 with another message, is a failed lookup and is not passed over.
- No shipment has been kept as a sample. The found replies are read in the layout the page's script reads, and the
  status map holds the bracketed labels the page itself reads in a row's wording, such as [已签收] ("signed
  for"). Other rows are staged by the shared wording rules.
- Rows keep their wall clock: the lookups write no zone.

## Limitations

- No location, delivery estimate, weight or service name. The proof-of-delivery link in a freight reply is not
  returned.

## Numbers

No public page shows a YUNWUJIE number, so there is no rule and the corpus holds no sample. Detection never offers
the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking page reads no number from its address, so the portal link opens it with its empty box. The server
answers that path with HTTP 404 and the page's script draws it, so the canary checks the home page.

## Testing

Set `YUNWUJIE_TRACKING_NUMBER` (and `YUNWUJIE_UNKNOWN_NUMBER` for the not-found answer) outside the repository and
run `npm run test:carriers:live -- carriers/yunwujie`.
