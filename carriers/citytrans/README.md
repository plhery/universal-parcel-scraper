# Citytrans

Citytrans shipments are tracked on the tracking bar of its site.

Citytrans, Citytrans GmbH of Schlieren, formerly Citytrans Kurier GmbH, is a Swiss courier,
logistics and storage company with locations in Zurich, Bern and Basel.

## Numbers

Its tracker finds a shipment by its reference number, delivery-note number or ERP order number.
No public page shows a whole number or its layout, so there is no rule. The adapter takes 4 to 40
letters, digits and hyphens with a digit.

## How it works

The "Sendungsverfolgung" bar on the home page posts the number, with no sign-in, key or CAPTCHA, to
the site's WordPress handler: `POST https://www.citytrans.ch/wp-admin/admin-ajax.php` with `action`
`get_data` and the number as `data`. The handler relays Citytrans's tracking service: its reply carries
the service's status code and the shipment as JSON text in `body`. The adapter reads the shipment's
statuses, with their time and German wording, its delivery window and its delivery address. A lookup
that fails to reach the site or hangs gets one more try.

- An empty shipment, `{}`, is a number the service does not hold: not found. The page then shows
  nothing.
- A shipment without statuses has no history yet.
- A shipment whose three numbers do not include the one asked, a refusal, or WordPress's `0` or `-1`
  is inconclusive. The service's 429 or HTTP 429 is a rate limit; the service's 5xx, another HTTP
  answer or a redirect is an unavailable tracker.

## Notes

- Statuses carry no codes, so the shared wording rules stage them.
- The page reads a status's time on the browser's clock. A time without an offset is kept as a wall
  clock.
- The delivery window is the estimate until a status says delivered. The loading window and the
  loading address are left out.
- No public number is known, so the found reply is synthetic, in the layout the home page's script
  reads, and no rule offers Citytrans.

## Links

Its tracker takes numbers only through a form that posts them, so no address opens one shipment.

## Testing

Set `CITYTRANS_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/citytrans`. The not-found check asks an invented number, or
`CITYTRANS_UNKNOWN_NUMBER` when set.
