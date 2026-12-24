# FREJA

FREJA is a privately owned Danish transport and logistics company in Skive, founded in 1985, with
branches in Denmark, Sweden, Norway, Finland, Poland and China. It runs road transport, sea and air
freight, project forwarding and contract logistics. The adapter tracks road consignments on the
road tracker's lookups.

## How it works

1. `direct`: one `POST https://en.freja.com/wp-content/themes/freja/tnt/tid_script.php` with the form
   `t={number}&dataType=xml`, as the road tracker's script sends it, with no cookie, token or CAPTCHA. When that
   answers no shipment and the number is an SSCC, one `POST .../tnt/sscc_script.php` with `s={number}&dataType=xml`,
   as the page then does. The first gets half of the attempt's time.
2. `retry`: the same again when a request fails to reach the site or hangs. The first attempt gets half of the budget.

## Notes

- Each lookup answers a number it does not hold with `success: false` and `Err001: TrackingId not found` or
  `Err001: SSCC not found`. Only both together are not found; any other refusal is inconclusive.
- The page asks the SSCC lookup for anything the first lookup does not find, but that lookup has answered a nine-digit
  number with a shipment, and neither reply repeats the number asked. The adapter asks it only for 18 digits with a
  valid GS1 check digit, and answers any other number from the transport ID lookup alone.
- The page draws seven status codes under its own names and leaves the others out; it shows a terminal or
  bonded-warehouse row only with a place. The adapter reads the same rows, stages them by those codes and fills a
  pickup or delivery row without a place with the pickup or delivery town, as the page does.
- Rows give a day and a time with no zone and are written in several countries: each keeps its wall clock in
  `local_time`.
- The estimated day is the one the page shows, until the consignment is delivered.
- The reply names the sender and the recipient, the delivery postcode and town and who signed the delivery row: all are
  read, with the gross weight, which the page writes in kilograms.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script reads. The live check covers
  the route and its not-found answer.
- The reply does not repeat the number asked, so its shipment is taken as the number's. The sender's address and
  reference, the coordinates and the number of units are not read.
- Sea and air freight are tracked on a separate page by container or waybill, which the adapter does not ask.

## Numbers

No public page shows a road transport ID or SSCC, so there is no rule and detection never offers the carrier: parcels
reach it by an explicit carrier or a universal provider's carrier name. SSCCs are shared by many carriers. The adapter
takes 5 to 40 letters and digits.

## Links

The road tracker reads a number written right after `?` in its address and searches on load.

## Testing

Set `FREJA_TRACKING_NUMBER` outside the repository for a found consignment and run
`npm run test:carriers:live -- carriers/freja`. The not-found check asks an invented number, or
`FREJA_UNKNOWN_NUMBER` when set.
