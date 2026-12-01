# HYE International Logistics

HYE International Logistics (环洋国际), based in Jiaxing, Zhejiang, holds an international express licence,
ships parcels from China, mainly to the United States and Vietnam, and delivers across the United States. Its
site is hyexp.net.

## How it works

1. `direct`: one `GET https://vip.hyeline.net/tms-saas-oms/oms/tms/tracequery/out/list?noList={number}&queryType=1&companyId=34&companyNo=HYE`, as the
   firm's guest page on tms.hyexp.net sends it (waybill numbers), with no cookie, token or CAPTCHA. The page also sends a
   `sign` header, which the API does not check.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

The request, the reply's checks and the reading of its scans are in [`outtrack.ts`](outtrack.ts), which it shares with [Lucky Sky](../lucky-sky/README.md) and [JR International](../jr-international/README.md).

## Notes

- A number the firm does not hold leaves the reply's `body` empty: only that is not found. A `result_code` other
  than 0 is inconclusive, and a reply whose waybills do not carry the number asked is refused.
- Scans give no zone and are made at stations in several countries: each keeps its wall clock in `local_time`.
- A scan's wording is written from its code as the page writes it; the destination, order date and child waybills
  are not read.

## Limitations

- No parcel of this firm has been seen found: the found reply is read as the guest page reads it, and scans are
  staged by the shared wording rules. The live check covers the route and its not-found answer.
- No delivery estimate, weight or delivery carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels
reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits
and hyphens.

## Links

The guest page looks numbers up in place, so no address names one and the catalog gives no tracking link.

## Testing

Set `HYE_TRACKING_NUMBER` (and `HYE_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/hye`.
