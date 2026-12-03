# KYM Express

KYM (跨运马) is a forwarder that ships from China to the United States. Its tracker, track.kymexpress.com, runs on the
tracking system Tclogx uses, on a host of its own, and links Tclogx's order platform and site.

## How it works

1. `direct`: one `POST https://wl.kymexpress.com/index/Index/trajectoryOrderDetail` with `order_number[]={number}`,
   as the tracking page asks it, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

The reader, [`trajectory.ts`](../tclogx/trajectory.ts), serves every firm on that system with its own lookup host.

## Notes

- A number the firm does not hold comes back as an empty list. The reply lists the waybills found, each with its
  number; only the one asked for is read, and a reply that lacks it is refused.
- Rows are read as the page reads them: newest first, each with its wall clock and text. A waybill with no row yet
  is listed without a history.
- The waybill's transport type (air or sea) is not kept.

## Limitations

- No KYM parcel has been seen found under a public number: the found reply is read as the tracking page reads it,
  and rows are staged by the shared wording rules. The live check covers the route and its not-found answer.
- No separate place, delivery estimate or weight.

## Numbers

No public page shows a KYM number, so there is no rule and detection never offers the carrier: parcels reach it by an
explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The catalog links to the tracking page with the number, which it looks up on load.

## Testing

Set `KYM_EXPRESS_TRACKING_NUMBER` (and `KYM_EXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the repository
and run `npm run test:carriers:live -- carriers/kym-express`.
