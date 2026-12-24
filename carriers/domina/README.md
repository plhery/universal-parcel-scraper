# Domina

Domina parcels are tracked on its own tracker.

Domina Entrega Total is a Colombian courier and logistics company.

## Numbers

Its tracker takes a guide number (número de guía). The public guides seen so far are gone from the tracker, so
there is no rule.

## How it works

The tracking page reads a picture CAPTCHA from `trackingbk.infokairos.com.co/api/v1/captcha`, which sets the
answer, base64-encoded, in its `captcha` cookie. The adapter reads that answer and posts it with the guía as JSON
(`captcha`, `trackingId`) to `/api/v1/tracking`, with the cookie, as the page does, and reads the shipment's
status and its history rows' dates and statuses. A lookup that fails to reach the service or hangs gets one more
try with a new CAPTCHA.

- HTTP 404 with "Tracking doesn't exist!" is a guía the service does not hold: not found. The page words it
  "Registro no encontrado".
- A shipment without history rows is a summary of its status, or has no history when it has no status either.
- A refused CAPTCHA ("CAPTCHA incorrecto", "CAPTCHA expirado"), a picture without its cookie, or a shipment naming
  another guía is inconclusive. HTTP 429 is a rate limit; another HTTP answer, the firewall's block page among
  them, an unavailable tracker.

## Notes

- The service sits behind Cloudflare, which refuses a client that does not name a browser, so the adapter sends
  a browser's user agent.
- Rows carry no codes or places, so the shared wording rules stage them. The shipment's status sets the current
  stage when the rules read it; otherwise the rows do.
- The page shows a row's date as the service writes it, and no found reply has been seen. The parser reads ISO
  and day-first times, keeps a time without an offset as a wall clock, and refuses another form as unreadable.
- The sender, the recipient and the destination town are read; the origin is not. The proof of delivery needs a
  code sent to the recipient (`/api/v1/tracking/requestCode` and `validateCode`), so the adapter does not read it.
- No public guía answers, so the found reply is synthetic, in the layout the tracking page's script reads.

## Links

The tracker's script would read a guide from `/idenvio/<number>`, but the server answers that
address with 404, so there are no tracking links.

## Testing

Set `DOMINA_TRACKING_NUMBER` outside the repository for a known guía and run
`npm run test:carriers:live -- carriers/domina`. The not-found check asks an invented guía, or
`DOMINA_UNKNOWN_NUMBER` when set.
