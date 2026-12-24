# Esbjerg Gods

Esbjerg Gods shipments are tracked on its AliceTMS tracker.

Esbjerg Gods is a Danish carrier with terminals in Esbjerg and Ringsted and vehicles across Denmark.
It runs fixed shuttle distribution of general cargo, part and full loads, courier and terminal
services.

## Numbers

No public page shows an Esbjerg Gods number, so there is no rule.

## How it works

The tracker is Esbjerg Gods' page in AliceTMS, an AngularJS app at `t.alicetms.dk`. The page posts the
company and the number as JSON to `/TrackAndTrace/Trace`, and the company alone to `/TrackAndTrace/License`,
without a session or CAPTCHA. Esbjerg Gods has two companies there, `Esbjerg-gods` and
`Esbjerg Gods Sjælland`, which its site opens from two forms. The adapter asks both at once and reads the
events of the shipment either holds. The reader, [alicetms.ts](alicetms.ts), is shared with
[TJW Fragt](../tjw-fragt/README.md).

- An empty shipment list from both companies is not found, once both License calls answer the company's
  key. The tracker gives an empty list for a company it does not know too; its License call answers one
  with a server error.
- A shipment without dated events has no history.
- A list with no shipment that names the whole number, or with several, is inconclusive. HTTP 429 is a rate
  limit, and another HTTP answer an unavailable tracker.

## Notes

- The tracker is slow to answer for a number a company does not hold, so the first lookup gets the whole
  budget, and the adapter declares no recognition.
- An event's time is epoch milliseconds, which the page shows in the viewer's zone, so it is kept as an
  instant.
- Events carry a name and no code. The shared wording rules do not read Danish, so a shipment's status stays
  unknown until the platform's event names are known.
- The page shows the sender's and the recipient's postcode, town and country, references, packages, event
  notes, photos and signatures. The adapter keeps the events' names and times, the recipient's postcode, town
  and country, and the signer's name on an event the shared wording rules read as the delivery.
- No public number is known, so the found reply is synthetic, in the layout the page's template reads, and
  no rule offers Esbjerg Gods.

## Links

The Standard Tracking form in the site's header opens
`t.alicetms.dk/#/Esbjerg-gods/TrackAndTrace/<number>`. Shipments on Zealand use a second AliceTMS
company, Esbjerg Gods Sjælland, which the header's Sjælland Tracking form opens; the catalog opens the
main one. The AliceTMS page has no search box, so the catalog's search page is the carrier's site.

## Testing

Set `ESBJERG_GODS_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/esbjerg-gods`. The not-found check asks an invented number, or
`ESBJERG_GODS_UNKNOWN_NUMBER` when set.
