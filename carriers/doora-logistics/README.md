# Doora Logistics

DOORA LOGISTICS CO., LTD. (두라로지스틱스), of Seoul, sends international express parcels,
e-commerce orders and general cargo from Korea, with partner networks in countries such as
Myanmar and Cambodia. Its site is doora.co.kr, and its parcels are tracked on its LMS at
lms.doora.co.kr.

## How it works

1. `direct`: one `GET https://lms.doora.co.kr/script/users/tracking.php?mode=search&search_no={number}`, the page
   Doora's site opens for a number, with no cookie, token or CAPTCHA. It answers HTML drawn on the server.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The page lists the scans oldest first, each with its date, time, country, status in English and Korean, and a
  remark. Only the table's row "Unregistered or Incorrect Tracking Number" is not found; a page without the scan table
  is a schema error, and a PHP or database error is inconclusive.
- The search box repeats the number the page answered for; another number is inconclusive.
- The page's script draws a row in red when its flag is set, as its staff tools mark a deleted scan, so such rows are
  skipped.
- Statuses are staged by the page's English wording: a few of the LMS's own words the shared rules miss are mapped, the
  rest go through the shared rules. The Korean status is read only when a row has no English one.
- The masked shipper and consignee names are read, as are the weight in a remark and who signed, when a delivery's
  remark says so. The page's script names the delivery partner and the number the parcel has there, which can be
  Doora's own.
- Times give no zone and are written in Korea and in the destination country: each keeps its wall clock in
  `local_time`.
- EFS Asia's tracker runs the same LMS script; the reading takes the provider's name so it can serve that tracker too.

## Limitations

- The remark's town and the delivery partner's telephone are not read. No delivery estimate.
- The page's script can resubmit a chosen reference (`search_ref`), for a reference several shipments share. Such a
  list has not been seen and is read as a schema error.

## Numbers

Its tracker takes a house air waybill or a reference of up to 20 characters. Doora publishes no format and one
archived lookup shows a waybill, so there is no rule and detection never offers the carrier: parcels reach it by an
explicit carrier or a universal provider's carrier name. The adapter takes 5 to 20 letters, digits and hyphens.

## Links

`www.doora.co.kr/?p=43bf98f0-5801-4251-89ff-f22199d58dff&bl=<number>` names one parcel and opens the LMS page for it
in a pop-up, which browsers block, so the tracking link is the LMS address, which opens one parcel when it carries
`mode=search`. The page id `p` names the site's tracking page, so the site rule needs it.

## Testing

Set `DOORA_LOGISTICS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/doora-logistics`. The not-found check asks an invented number, or
`DOORA_LOGISTICS_UNKNOWN_NUMBER` when set.
