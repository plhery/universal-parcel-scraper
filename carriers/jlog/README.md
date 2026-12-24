# JLog

JLog is the brand of JetLog (Pty) Ltd in Cape Town. It runs e-commerce fulfilment, warehousing,
customs clearing, sea and air forwarding and fine-art crating, and delivers with its own vehicles,
including regional runs to the Garden Route. Its international parcels travel with FedEx and DHL
and its domestic ones partly through Bob Go, MDS Collivery and EMIT. Its site is jlog.co.za. The
adapter reads its public tracking page.

## How it works

1. `direct`: `GET jlog.co.za/tracking/{reference}/`, without a session or CAPTCHA. The server renders
   the page whole. A shipment's page states it as schema.org `ParcelDelivery` JSON-LD, with the
   reference and its events newest first, and draws the same events as its journey, each with a
   hub or town. A reference the tracker does not hold gets HTTP 404 and an error card repeating
   it, read as not found.
2. `retry`: the same read once more after a request fails to reach the page or hangs. The first
   attempt gets half of the budget.

## Notes

- Both the JSON-LD and the page's heading must name the reference asked. The journey must list the
  JSON-LD's events wording for wording, so a page that changed its layout fails as a schema error
  rather than losing places.
- The JSON-LD dates each event with the offset the carrier states; the journey's own dates carry
  no time and are not read.
- An event's place comes from the journey. Hubs appear by code (`WIT`) or town name.
- Wordings carry no code. They are mapped in [statuses.json](statuses.json). A wording with a
  dash pairs a milestone with the driver app's step, so another step of a mapped milestone keeps
  its stage. Other wordings fall to the shared wording rules.
- A shipment not yet collected lists no event and a notice instead of its journey, while its status
  pill says in transit. The notice is read as registered, without events.
- The page loads Cloudflare's passive script on every page. A bot check is a challenge page or a
  CAPTCHA widget in place of the tracker.
- The block the page labels "Receiver" gives the recipient's name as shortened there, the town and
  the destination country. The JSON-LD's `deliveryAddress` can name another country, so it is not
  read, nor is the sender's town.

## Limitations

- No expected delivery, weight, service or proof of delivery.
- The page takes FedEx, DHL, Bob Go, MDS Collivery and EMIT waybills too. Its replies for those
  have not been seen.
- `GET app.jlog.co.za/api/track/agent?ref={reference}` answers 404 for the references the page
  finds, so it is not used.
- The tracking facade takes a reference of letters alone, such as the nine-letter example, only
  when a detection rule claims it, and no rule claims JLog's. Such references reach the adapter
  only when it is asked directly.

## Numbers

Its tracker takes JLog references and FedEx, DHL, Bob Go, MDS Collivery and EMIT waybills, usually
seven to fourteen letters and digits. The corpus holds the tracker's two input examples, a JLog
reference of nine letters and a twelve-digit waybill. Neither shape is JLog's alone, so there is no
rule. The adapter takes four to 32 letters and digits, as the page's form does.

## Links

`jlog.co.za/tracking/<number>` opens one shipment. A pasted link names JLog, for a
reference of letters alone too, which reads as a number nowhere else.

## Testing

Set `JLOG_TRACKING_NUMBER` and optionally `JLOG_UNKNOWN_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/jlog`.
