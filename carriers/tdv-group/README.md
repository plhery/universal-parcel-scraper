# TDV Group

TDV Group expeditions are tracked through the lookup its tracking page makes.

TDV Group, of Valado dos Frades in Portugal, carries road freight to the rest of Europe and the
UK, parcels, air and sea freight, and distributes in Portugal from its hubs.

## How it works

1. `direct`: one `POST https://portal.tdv-group.com/PortalCliente/Portal.xsjs?cmd=Localizar_ReservaExt`
   with the JSON body `{"userid":null,"fiori_token":null,"lang":"en","Search":<code>}`, as the
   tracking page posts the code from its address. It needs no account, cookie, key or browser.
2. `retry`: a request that fails to reach the portal, or hangs, is sent once more.

- A known code is HTTP 200 with the expedition: its number in `DocNum`, which must be the code
  asked, and its steps oldest first in `TrackAndTrace`, each with a status code, its wording, a
  date and a time.
- An unknown code is HTTP 500 with the text `Expedição não encontrada` and nothing else. Any
  other 500, a redirect or a 404 is a failure, and a 429 a rate limit. An expedition with no
  steps has no history.
- Recognition makes the same request.

## Notes

- A step's date and time come without a zone and the page prints them as they are, so they stay
  wall clocks. The page's script does not fix their layout: the parser takes the ISO and the
  day-first dates and the colon or four-digit times an SAP portal gives, and a step without a
  time keeps its day. Any other layout is a schema failure.
- The codes and their English wording come from the portal's script and translations, and map to
  stages in [`statuses.json`](statuses.json). `GRU` and `REC` share the wording "In Collection":
  `REC` is the collection, `GRU` the groupage after it. `DLA` hands the expedition to an agent for
  delivery, so it stays in transit. A code the map lacks is staged by its wording.
- When a partner delivers, the reply's `link` carries the partner's number and its tracking link.
  The number becomes the delivery tracking number, and the partner the delivery carrier, only when
  the link carries the number and names one catalog carrier.
- A step's remarks and the attached documents, such as the proof of delivery, are not read.

## Limitations

- No place, estimate, weight, sender or recipient.
- No public code is known, so the found reply is synthetic and no live reply has shown a step's
  date and time layout.

## Numbers

Its tracker takes an expedition code. No public page shows one, so there is no rule.

## Links

`portal.tdv-group.com/tracktrace/<reference>` looks one shipment up, and the library reads the
reference from that address.

## Testing

`npm run test:carriers:live -- carriers/tdv-group` asks an invented code, or
`TDV_GROUP_UNKNOWN_NUMBER` when set, and with `TDV_GROUP_TRACKING_NUMBER` set outside the
repository also reads a known expedition.
