# BFT Logistik

BFT Logistik shipments are tracked on its own tracker.

BFT Logistik is a Danish distribution company in Karlslunde for deliveries, warehousing, linehaul
and installation logistics.

## Numbers

The tracker asks for the shipment id. No public page shows one, so there is no rule.

## How it works

The tracker is an app at `t.bftlogistik.dk` whose script reads the shipment from
`tntapi.bftlogistik.dk/api/v1/orders/anonymous/<id>` without a session or CAPTCHA. The adapter asks for the
id the same way and reads the shipment's status and the scans of its packages: their times and comments. A
lookup that fails to reach the tracker or hangs gets one more try.

- HTTP 404 with the text "Order not found" is an id the tracker does not hold: not found. The page words it
  "Der findes ikke noget på det søgte shipmentnummer".
- A shipment whose packages have no scans has no history yet.
- A reply for another shipment id is inconclusive. HTTP 429 is a rate limit, and another HTTP answer,
  a bare 404 included, an unavailable tracker.

## Notes

- The shipment's `deliveryStatus` sets the stage: the page's progress rail names statuses 1 to 5, from data
  received to delivered, and its order list marks status 6 as a cancelled order, read as an exception. The
  scans' comments are free text without codes.
- The packages of one shipment share most scans, so each scan is kept once.
- A scan's time without an offset is kept as a wall clock, as the page shows it.
- The sender, the recipient and their address, the place chosen for the delivery (`placement`), the booked
  services and the packages' weights are read as the page labels them. The day and hours under the page's
  headline are only named in `unread_estimates`.
- The recipient's phone, the order reference, the packages' contents and volumes, photos, signatures and
  coordinates stay out of the result.
- No public shipment id is known, so the found reply is synthetic, in the layout the tracking page's script
  reads, and no rule offers BFT Logistik.

## Links

`t.bftlogistik.dk/#/t/<id>` opens one shipment.
Its home page is a sign-in form, so the catalog names no search page.

## Testing

Set `BFT_LOGISTIK_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/bft-logistik`. The not-found check asks an invented id, or
`BFT_LOGISTIK_UNKNOWN_NUMBER` when set.
