# Shiprocket

Shiprocket is an Indian shipping platform: merchants book their parcels with couriers through
it and send their buyers its tracking page. ShiprocketX (SRX) is its cross-border service, which
carries a parcel from the merchant in India to a buyer abroad under Shiprocket's own AWB.
Tracked through the tracking page Shiprocket serves for an AWB.

## How it works

1. `direct`: one `GET https://shiprocket.co/tracking/{awb}`. It needs no cookie, token, account
   or browser. The HTML page is the merchant's tracking page. Its inline script declares the
   shipment as `var apidata = {…};`, JSON that the browser renders: the shipment's AWB, its
   service, its rows newest first, each with an activity, often a place, and a day with a
   24-hour clock, and the courier's delivery estimate. Pages that render the rows in their
   markup instead give the courier or service, the AWB, the order's day and the rows with a day
   and month and a twelve-hour clock; while a delivery is still to come, one
   `GET https://apiv2.shiprocket.co/pocx/tracking-order-edd/{order id}` follows for their
   delivery estimate, by the order id the page holds in a hidden field. An estimate that fails
   or says nothing leaves the history without one.
2. `retry`: one more try when the page's request fails to reach the site or hangs. The first
   try gets half of the budget.

- The page counts only when the AWB it holds and shows is the one asked. The declared data
  counts only when it holds one shipment, under the AWB asked; data that does not parse is a
  changed page.
- An unknown AWB is HTTP 400 with Shiprocket's "AWB Not Found" page: not found. That page under
  another status, another HTTP 400, a redirect and a missing route are not.
- A bot check in place of the page is a challenge. The page loads reCAPTCHA for its own buyer
  forms, which is no check.
- Recognition reads the page alone, without the estimate.

## Notes

- Pages that render the rows in their markup come in two templates, which label the rows and
  name the courier differently; both are read.
- The rows name no zone. Rows in the page's markup name no year either: the order's day, which
  the page gives with its year, sets it, as rows come after the order. Without it, the year is
  the latest that puts the row no later than the day after the read. Rows dated after the read
  are dropped.
- Shiprocket keeps India's clock: its estimate comes as a date in `Asia/Kolkata`, and its order
  row is written at midnight of the order's day. Rows on India's clock are those of a courier
  that delivers only within India, such as Delhivery or Blue Dart, rows placed in an Indian
  state, as the domestic courier's hubs are ("Gurgaon_Hub (Haryana)", "DELHI"), and
  Shiprocket's own order and export hub rows.
- ShiprocketX rows abroad keep their wall clock: they come from the destination's carrier or a
  transit hub, and the page names no zone for them. Unplaced rows of another partner, such as
  USPS's pre-advice, keep it too. The page does not say which clock the pre-advice keeps, and it
  is filed while the parcel is still in India: `dateLocalClocks` dates it on the clock of the
  rows beside it, India's.
- A row at midnight gives its day only.
- The order's row is placed at the buyer's town, so that place is the delivery address rather
  than the row's. The page's data also names the consignee and gives the buyer's address,
  town, postcode and country, as the page shows or masks them.
- The domestic courier's wording is kept as it comes. "Manifested - Out for Pickup" is a
  pickup still to come, and "Dispatched - Delivering At Shiprocket Warehouse" takes a
  ShiprocketX parcel to Shiprocket's export hub, not to the buyer. The export hub's rows,
  such as "Received At DC" and "AWB Handed over to Flight", are transit, not the first
  acceptance. Wording that starts with RTO, return to origin, is the way back to the merchant.
  So are the rows after Amazon's "Undeliverable": its courier writes no RTO, and its last
  "Delivered" is then the merchant's. Its "ReturnInitiated" is only a return label being made
  ([Amazon Shipping](../amazon-shipping/README.md)) and gets no stage. A parcel on its way back
  keeps no delivery estimate, though the page still gives the old one.
  The map in `statuses.json` stages the rows seen and the shipment statuses of [Shiprocket's
  own list](https://www.shiprocket.in/knowledgebase/order-shipment-manifest-statuses/) and of its
  API's ([copy](https://github.com/amrahulsaini/casebuddy/blob/HEAD/lib/shiprocket-status.ts)),
  which settle that a pickup scheduled or in error is still to come and that "RTO Acknowledged"
  is the merchant with its parcel back. Other rows fall to the shared wording rules.
- A row that names UniUni, a partner of ShiprocketX abroad, gives it as the delivery carrier. The
  page does not give its number.
- The service the page names beside the AWB, such as "SRX Economy", is the service name.
- An older shipment's page is an archived view: its last status, the day of that status, its
  service and its AWB, without rows, which only the buyer sees after a code sent to their
  phone. It is read as a summary without history. After about a year the AWB is not found.
- The page's data also names the shop the parcel comes from and gives its weight, in kilograms as
  in all of [Shiprocket's API](https://apidocs.shiprocket.in/). Pages that render the rows in their markup give neither.
- The order's reference and contents, the buyer's phone and e-mail, the delivery code, the
  shipment's origin and the map of the delivery address are never read.

## Limitations

- No proof of delivery.
- A ShiprocketX delivery abroad has a wall clock, so it gives no delivery time.
- An archived view gives no history.

## Numbers

ShiprocketX's AWBs are 13 digits starting `832`, as archived tracking pages and Shiprocket's
API documentation show them. No other 13-digit AWB in archived links to Shiprocket's tracker
starts `832`; Delhivery's and Xpressbees' use other prefixes. `shiprocket-1` claims that shape
as a preferred low-confidence rule, since Delhivery's waybills share the length and its
prefixes vary by client. The tracker also answers other couriers' AWBs, so a link to it names
Shiprocket whatever the number.

## Testing

`SHIPROCKET_TRACKING_NUMBER=... SHIPROCKET_UNKNOWN_NUMBER=... npm run test:carriers:live -- carriers/shiprocket`
