# EFS Asia

EFS is an Incheon cross-border e-commerce shipper sending Korean shops' orders abroad and handing them to a
delivery carrier in the destination country. Its site is efs.asia, and its parcels are tracked on its LMS at
web.efs.asia.

## How it works

1. `direct`: one `GET https://web.efs.asia/script/users/tracking.php?mode=search&search_no={number}`, the page the
   tracker's own form and links open, with no cookie, token or CAPTCHA. It answers HTML drawn on the server.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The tracker is an install of the LMS [Doora Logistics](../doora-logistics/README.md) runs, with the same search box
  and scan table, so the adapter uses Doora's reading of it. EFS's install draws its scan rows without the ids Doora's
  gives them, so the adapter numbers them first.
- Only the table's row "Unregistered or Incorrect Tracking Number" is not found; a page without the scan table is a
  schema error, and a PHP or database error is inconclusive. The search box repeats the number the page answered for;
  another number is inconclusive.
- Statuses are staged by the page's English wording, through the LMS's own few words and the shared rules; the
  Korean status is read only when a row has no English one.
- Times give no zone and are written in Korea and in the destination country: each keeps its wall clock in
  `local_time`.

## Limitations

- No live sample is known: the found page is synthetic, in the row layout an open-source tracker's copy of an EFS page
  shows. The live check covers the route and its not-found answer.
- The shipper and consignee names, the order number, the remarks and the delivery partner the page names, with its
  number and telephone, are not read. No delivery estimate.

## Numbers

Its tracker takes a house waybill or a reference of up to 30 characters. No public page shows an EFS number, so there
is no rule and detection never offers the carrier: parcels reach it by an explicit carrier or a universal provider's
carrier name. The adapter takes 5 to 30 letters, digits and hyphens.

## Links

The tracker opens one parcel from its `search_no` parameter.

## Testing

Set `EFS_ASIA_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/efs-asia`. The not-found check asks an invented number, or
`EFS_ASIA_UNKNOWN_NUMBER` when set.
