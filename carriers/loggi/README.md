# Loggi

Reads Loggi's public tracking page through the optional TRAWL browser service.

## Retrieval

The browser clears Cloudflare's page check, then Loggi's server includes the shipment in
the page's React component data. The adapter reads those props without running their scripts
and checks both the route and the shipment's whole tracking code. A loaded page or a cleared
challenge alone does not confirm a parcel. Unknown codes render the tracker's missing-page view.

The parser retains scan wording and facility towns. A scan's own description and, on the
delivery, its notes follow the wording in brackets, and whoever took a delivered parcel is
`signed_by`. Where it was left, as `Na portaria`, and those notes are its `delivery_note`. A Correios number beside
Loggi's code names Correios as the delivery partner. The person's document, the sender's name, which the page masks
down to its first and last letters, and the verification state stay out of results. The history supplies calendar
days, so scans keep dates without invented times or offsets and retain the page's order within a day.

## Limitations

The tracker takes eight-character codes and the label codes shippers print, which it keeps as
the parcel's own code. Loggi's [integration guide](https://ajuda.loggi.com/hc/pt-br/article_attachments/24666937586957)
asks shippers for 13 to 23 letters and digits, mixed, and the adapter takes that range. Each
shipper picks its own label scheme, so detection offers Loggi for three layouts only: four letters,
a digit, seven letters and a digit; NE, fourteen hexadecimal characters and LG; and Amazon's AM,
nine digits and LO, which [shipping guides](https://melhorenvio.com.br/blog/frete-e-logistica/codigo-de-rastreio/) send
to Loggi's tracker. Other label codes are tracked when Loggi is chosen. Numeric sorter codes,
invoice keys, older merchant references and internal package ids are not supported.

The eight-character code overlaps other carriers, and each label layout is one shipper's
scheme, so all four rules are low-confidence suggestions. No cheap HTTP recognition is
available; browser recognition makes the same lookup. GLS's TrackIDs take the eight characters
too, so outside Brazil that rule offers Loggi only once the others have missed the code.
Loggi's eight characters mix letters and digits throughout; a code with a run of five digits or
more, as in a shop's order number of a letter prefix and digits, is not offered. Cloudflare can
still refuse the browser, which is a challenge: the next read then gets half the time, and
after three in a row lookups leave the page for half an hour
([PageRest](../../core/runner/pageRest.ts)). Loggi has no second source of its own; 17TRACK,
asked for Loggi by name, shows the same scans by day without the notes and who took the parcel.
A reused code can require the recipient's postcode on the public form; the adapter does not
submit recipient verification.

## Links

The catalog links `app.loggi.com/rastreador/{code}`, the page the adapter reads. Cloudflare
holds automated Chrome on its check there, so the daily link check does not open it.

## Testing

Set `FLARESOLVERR_URL` and `LOGGI_TRACKING_NUMBER`, then run
`npm run test:carriers:live -- carriers/loggi`. `LOGGI_UNKNOWN_NUMBER` also checks an unknown code.
