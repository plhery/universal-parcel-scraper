# QYZW International Supply Chain

QYZW (勤燕泽巍国际供应链管理（广州）有限公司) is a Guangzhou forwarder that ships FBA and parcel freight by air and sea.
Its site is qyzw56.com.

## How it works

1. `direct`: one `GET https://fms.yunwuyun.com/api/fms/bizTrace/getTraceList/{number}`, as the site's tracking page
   asks it, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The tracking page asks the forwarding system QYZW runs on, 运物云 (Yunwuyun), which other forwarders use too. The
  lookup names no firm, so it answers for any job the system holds.
- A number the system does not hold leaves `result` an empty list. The page takes a tracking or FBA number, and the
  job it finds may carry another number, so the reply is not checked against the number asked.
- Rows are read as the page reads them, each with its status, remarks and wall clock or day, newest first. A job with
  no row yet is listed without a history.

## Limitations

- No QYZW job has been seen found under a public number: the found reply is read as the tracking page reads it, and
  rows are staged by the shared wording rules. The live check covers the route and its not-found answer.
- No place, delivery estimate or weight.

## Numbers

No public page shows a QYZW number, so there is no rule and detection never offers the carrier: parcels reach it by
an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The tracking page takes the number only from its search box, so the catalog gives no tracking link.

## Testing

Set `QYZW_TRACKING_NUMBER` (and `QYZW_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/qyzw`.
