# Ramberg

Ramberg shipments are tracked on its own tracker.

Ramberg is a Norwegian freight carrier with its head office, terminal and warehouse in Sande near
Drammen and terminals at Langhus, Trondheim, Stavanger and Bergen. It carries general cargo and part
loads on fixed routes across Norway and offers cross-docking.

## Numbers

The tracker takes a waybill or parcel number. No public page shows a Ramberg number, so there is no
rule.

## How it works

The tracking page's script posts the waybill number (`sendnummer`) or the parcel number (`kollinummer`) to
`tracking.php` in the site's theme, without a session or CAPTCHA, and gets JSON with the numbers it read, an
error, the sender, recipient, order details, delivery receipt, estimated delivery, proof-of-delivery links and
scans. The adapter posts an SSCC, with or without its 00, as a parcel number and any other number as a waybill
number, the other field empty as the page leaves it. It reads the scans' date, time and text, the receipt's
date and the estimated delivery. A lookup that fails to reach the tracker or hangs gets one more try.

- The error "Finner ikke sending" or "Finner ikke kolli" for the number asked is a number the tracker does not
  hold: not found. The page shows that error.
- A shipment without scans has no history yet.
- A reply that names another number, or another error, is inconclusive. HTTP 429 is a rate limit, and another
  HTTP answer or an HTML page an unavailable tracker.

## Notes

- A dated delivery receipt, shown under "Kvittering mottatt", makes the shipment delivered. The scans are free
  text without codes, so the shared wording rules stage them otherwise.
- The estimated delivery date is kept until a receipt arrives.
- Scan dates and times come without a zone and are kept as wall clocks; a scan without a time keeps its date.
- The sender, the recipient and their address are read, and who signed the receipt. The sender's address, the
  references, the order's details and the proof-of-delivery links stay out; the page states no unit for the
  weight.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script reads,
  and no rule offers Ramberg.

## Links

The page looks a waybill number up on opening `www.ramberg.no/sporing/<number>/` or
`www.ramberg.no/sporing/?tracking_number=<number>`. The catalog sends people to the tracking page.

## Testing

Set `RAMBERG_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/ramberg`. The not-found check asks an invented number, or
`RAMBERG_UNKNOWN_NUMBER` when set.
