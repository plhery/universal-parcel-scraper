# TJW Fragt

TJW Fragt shipments are tracked on its AliceTMS tracker.

TJW Fragt is a Danish carrier formed by the merger of Rømming Dankurér and Tjw Transport, with its
terminal in Karlslunde. It runs courier transport across Europe, distribution, part and full loads,
and next-day delivery across Denmark.

## Numbers

No public page shows a TJW Fragt number, so there is no rule.

## How it works

The tracker is the company's page in AliceTMS, under the name `romming`, an AngularJS app at
`t.alicetms.dk`. The page posts the company and the number as JSON to `/TrackAndTrace/Trace`, and the
company alone to `/TrackAndTrace/License`, without a session or CAPTCHA. The adapter reads the events of the
shipment the company holds with the platform's reader, shared with
[Esbjerg Gods](../esbjerg-gods/README.md), which describes the replies.

- An empty shipment list is not found, once the License call answers the company's key. The tracker gives an
  empty list for a company it does not know too; its License call answers one with a server error.
- A shipment without dated events has no history.
- A list with no shipment that names the whole number, or with several, is inconclusive. HTTP 429 is a rate
  limit, and another HTTP answer an unavailable tracker.

## Notes

- The tracker is slow to answer for a number it does not hold, so the first lookup gets the whole budget,
  and the adapter declares no recognition.
- An event's time is kept as the instant the page shows. Events carry a name and no code, which the shared
  wording rules do not read in Danish, so a shipment's status stays unknown until the platform's event names
  are known.
- The adapter keeps the events' names and times, the recipient's postcode, town and country, and the signer's
  name on a delivery. The sender's place, the references, notes, photos and signatures the page shows stay out.
- No public number is known, so the found layout is tested with Esbjerg Gods' synthetic reply, and no rule
  offers TJW Fragt.

## Links

The tracking box on the company's site opens `t.alicetms.dk/#/romming/TrackAndTrace/<number>` over
plain HTTP; the catalog uses HTTPS. The AliceTMS page has no search box, so the catalog's search
page is the company's tracking page.

## Testing

Set `TJW_FRAGT_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/tjw-fragt`. The not-found check asks an invented number, or
`TJW_FRAGT_UNKNOWN_NUMBER` when set.
