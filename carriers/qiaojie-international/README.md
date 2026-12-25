# Qiaojie International Logistics

Qiaojie International Logistics (巧捷国际物流), of Jiangsu, ships parcels by air from China, mainly to the United
States, where a partner delivers them. Its site is qiaojiexp.net.

## How it works

1. `direct`: one `GET https://vip.hyeline.net/tms-saas-oms/oms/tms/tracequery/out/list?noList={number}&queryType=1&companyId=34&companyNo=QIL`, as the
   firm's guest page on tms.qiaojiexp.net sends it (waybill numbers), with no cookie, token or CAPTCHA. The page also sends a
   `sign` header, which the API does not check.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

The request, the reply's checks and the reading of its scans are in [`outtrack.ts`](../hye/outtrack.ts), which it shares with [HYE International Logistics](../hye/README.md).

## Notes

- Qiaojie runs on HYE's system under HYE's company id: the company code tells them apart, and either firm's code
  leaves the other's waybills out.
- Rows state no zone and are all on China's clock, the American ones too: read there, the partner's rounds leave
  before dawn and end in the afternoon, and read on the place's own clock they would leave at night.
- Status rows carry the waybill's destination as their station wherever they are made, so a station that names only a
  country places nothing. A ZIP+4 code is cut to its five digits, as the rest names the recipient's block.
- `Loaded onto a vehicle` can come under the code of the delivery steps a day before the partner's facility takes the
  parcel in: [status.ts](status.ts) reads it as transit, and the rows by their wording.
- A number the firm does not hold leaves the reply's `body` empty: only that is not found.

## Limitations

- Its rows have been seen on one route, to California.
- The delivering partner is not named, and no delivery estimate or weight is given.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels
reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits
and hyphens.

## Links

The guest page looks up the number in its `serialNumber` parameter.

## Testing

Set `QIAOJIE_INTERNATIONAL_TRACKING_NUMBER` (and `QIAOJIE_INTERNATIONAL_UNKNOWN_NUMBER` for the not-found answer) outside
the repository and run `npm run test:carriers:live -- carriers/qiaojie-international`.
