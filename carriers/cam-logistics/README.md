# Cam Logistics

Cam Logistics sends door-to-door parcels and consolidated air and sea cargo from Miami, with an
office in Elizabeth, New Jersey, to Mexico, Central America and South America. Its site,
cargaaereamaritima.com, where camlogistics.net leads, links its Helgasys host for tracking and
sign-in.

## How it works

Its tracker is its host on Helgasys, warehouse and courier software that gives each mailbox and
forwarding firm its own host. The shared reader in
[Smart Cargo Express's helgasys.ts](../smart-cargo-express/helgasys.ts) reads `camlogistics.helgasys.com`:

1. `direct`: `GET https://camlogistics.helgasys.com/consulta-estado/consultarEstadoTransportadorWSDOS?datos=<JSON>`,
   the search the tracking page's script makes with the reference in `campo`, without a session
   or token.

The record is kept only when it carries the reference asked: its seal, its reference, its delivery
guide, the store tracking it arrived under, or a longer store tracking that ends with the
reference. Only HTTP 404 with the platform's sentence naming that reference, "No se encontró la
referencia …", is not found. Any other status, page or reply is a failure.

## Notes

- States keep the platform's clock, Bogotá's, wherever the parcel was scanned. Each keeps its wall
  clock beside the instant read in that zone.
- A state's stage comes from its code, which the platform names, by the map in
  [Smart Cargo Express's status.ts](../smart-cargo-express/status.ts). The firm's wording of the
  state is the description.
- A Servientrega, TCC or Coordinadora guide the page names becomes the delivery hand-off.
- The destination's country and town and the weight in kilograms are read. The remarks and places beside the
  states are not, nor the client, photos and values.

## Limitations

- No reference from Cam Logistics is public. The found layout is read from another Helgasys firm's public
  record, and the live check covers the request and the not-found answer.

## Numbers

No public page shows a reference from Cam Logistics, so there is no rule. The adapter takes 4 to 40
letters, digits and dashes with a digit. Detection never offers the carrier: parcels reach it by an
explicit carrier.

## Links

The tracking page reads a reference from its `tracking_number` parameter and searches it on load,
so the catalog links the page with the number.

## Testing

`npm run test:carriers:live -- carriers/cam-logistics` asks for an invented reference and expects not found.
`CAM_LOGISTICS_TRACKING_NUMBER` set outside the repository also reads a guide's states, and
`CAM_LOGISTICS_UNKNOWN_NUMBER` replaces the invented reference.
