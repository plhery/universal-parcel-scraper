# Cititrans

Cititrans (亦邦物流) is a Shenzhen forwarder for the Middle East and Africa, with its own last mile in
the United Arab Emirates and Saudi Arabia. Its site is cititrans.com.

## How it works

1. `direct`: one `POST https://www.cititrans.com/dcat/trkOrderShow/getOrderTrackingOms` with
   `{"nos":[{"waybillNo":"{number}"}]}`, as the tracking page's e-commerce parcel tab sends it, with no cookie, token or
   CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- A number the service does not hold leaves `data` empty: only that is not found. A reply that is not a success, or
  that has no list, is inconclusive.
- The page draws each parcel's rows newest first, read with the zone each row gives. A row whose zone is an offset is
  an instant; one without a zone the adapter can read keeps its wall clock in `local_time`.
- Rows are worded in English and Chinese. The adapter reads the English, else the Chinese, and stages rows by the
  shared wording rules.
- A parcel that names a waybill or order number must name the number asked.
- The page's other tab looks up 运到门 (YunDaoMen) freight orders on `/track/newQueryCommonTrackByNo/{number}`: the
  group's Amazon FBA sea and air consignments, traced carton by carton through container loading, sailing and port
  arrival. That is another brand's freight, not a Cititrans parcel, so the adapter does not ask it.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws, and the format of a
  row's zone is not seen. The live check covers the route and its not-found answer.
- Rows have no place of their own. No delivery estimate or weight. The order number and the places the parcel ships
  from and to are not read.

## Numbers

The tracking page's built-in examples are freight orders, and no public page shows a parcel number, so there is no
rule and detection never offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier
name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The tracking page takes the number in its form, so no address opens one parcel.

## Testing

Set `CITITRANS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/cititrans`. The not-found check asks an invented number, or
`CITITRANS_UNKNOWN_NUMBER` when set.
