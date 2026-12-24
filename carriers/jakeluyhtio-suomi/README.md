# Jakeluyhtiö Suomi

Jakeluyhtiö Suomi parcels are tracked on its own tracker.

Jakeluyhtiö Suomi, Jakeluyhtiö Suomi Oy of Vantaa, is a Finnish home-delivery network owned by
Finnish media houses. Its carriers bring newspapers, addressed letters, direct mail and small
parcels from online shops to the door or mailbox across Finland. Its tracker shows a parcel's
stages and expected delivery day, and the other tracking code of a parcel that has one.

## Numbers

Its tracker asks for the shipment number (lähetystunnus). No public page shows a whole number or
its layout, so there is no rule.

## How it works

The tracking page reads the number from its address and asks
`pyz9okhc67.execute-api.eu-west-1.amazonaws.com/default/JYS-ack-history-PROD` for it as `document_id`,
without a key, session or CAPTCHA. The service answers a list of shipments, as one number can hold
several. The adapter reads the shipment of that number with the newest step: its steps' times,
places and English wording, its estimated delivery day and its weight. A lookup that fails to reach
the tracker or hangs gets one more try.

- HTTP 404 with "Not found with the given document_id", or an empty list, is not found.
- A shipment without steps has no history yet.
- A list without the number asked for is inconclusive. HTTP 429 is a rate limit, and another HTTP
  answer, another 404 among them, an unavailable tracker.

## Notes

- The steps carry no code the page reads. The shared wording rules stage their English wording; a
  status map needs the wording of real replies.
- A step's time with an offset is kept as an instant; without one, as a wall clock, as the page
  shows it.
- The page shows the destination postcode and town, all it says of the recipient's address, which are read. It shows
  the other tracking code without saying whose it is, so that code is not.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script
  reads, and no rule offers Jakeluyhtiö Suomi.

## Links

`https://seuranta.jakeluyhtio.fi/seuranta/{trackingNumber}` opens the tracker on the number, as
the form on jakeluyhtio.fi does. A pasted link on that host, also under its Swedish and English
paths `/uppfoljning/` and `/tracking/`, names Jakeluyhtiö Suomi.

## Testing

Set `JAKELUYHTIO_SUOMI_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/jakeluyhtio-suomi`. The not-found check asks an invented
number, or `JAKELUYHTIO_SUOMI_UNKNOWN_NUMBER` when set.
