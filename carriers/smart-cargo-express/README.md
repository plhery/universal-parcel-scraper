# Smart Cargo Express

Smart Cargo Express is a Bogotá mailbox and cargo firm with a warehouse in Miami, formerly ProCarga
Colombia. Its site, smartcargo.com.co, links the ProCarga Colombia host on Helgasys, which now leads
to `smartcargo.helgasys.com`, named Smart Cargo Express.

## How it works

Helgasys is Colombian warehouse and courier software that gives each mailbox and forwarding firm
its own host. This folder holds the platform's shared reader, [helgasys.ts](helgasys.ts), and its
map of states, [status.ts](status.ts); every other Helgasys firm brings only its host.

1. `direct`: `GET https://smartcargo.helgasys.com/consulta-estado/consultarEstadoTransportadorWSDOS?datos=<JSON>`,
   the search the tracking page's script makes, without a session or token. `datos` is the page's
   form as JSON, with the reference in `campo`.

The page takes a seal number, a reference, a delivery carrier's guide or the store tracking a
mailbox parcel arrived under, and the search ignores case. It also finds a stored tracking that
ends with the reference: a FedEx tracking number finds the label barcode that ends with it. The
record is kept only when it carries the reference asked in one of those fields, or, for ten
characters or more, at the end of its store tracking.

The host answers the record as JSON, served as `text/html`. A reference it holds nothing under gets
HTTP 404 with "No se encontró la referencia <reference>.", and only that sentence naming the
reference asked is not found. Another 404, a refusal, a block page or a reply without the record's
fields is a failure.

## Notes

- `Seguimiento` is a JSON string of states, newest first. Each gives a clock, the state's code
  (`estado`) and the firm's wording of it (`estadoAlt`), which the page shows and the adapter keeps
  as the description, with the code as the provider code.
- Clocks are on the platform's zone, Bogotá's: every host's page names `America/Bogota`, and a
  Miami warehouse's keying-in reads five hours behind the UTC clock of the photo taken with it,
  while Miami was four hours behind. Each state keeps its wall clock beside the instant read in
  that zone; a clock ahead of the read keeps only the wall clock.
- The stage comes from the code. The page's script reads a code that names `DIGITADO` as the
  origin, `ENTREGADA A DESTINATARIO` and `ENTREGADA` as delivered, and shows `BLOQUEADO` at no step,
  which the map leaves as a hold. The other codes come from a public record and from ServiCargo
  Express's site, which lists the states it sees with their steps.
- The page opens a Servientrega, TCC or Coordinadora guide (`Guia_Servientrega`) with the carrier
  `descripcion_transportadora` names. Those three become the delivery hand-off. "ENVIA AVEONLINE" is
  left out, as its guide may be Aveonline's rather than Envía's, and so is a guide passed to another
  Helgasys firm, whose name the scripts do not tie to a catalog carrier.
- `Destino` holds the country, the department and the town, as "Paraguay - Asunción - Asunción". Only
  the country is read, as nothing tells whether the town is the recipient's or that of the firm's
  branch; a destination in another form is left out.
- The weight is `Peso_kg`, which agrees with the pounds beside it. `Peso`, which the page shows, is in
  a unit named only by a number.
- `Fecha_Entrega` is not a delivery's day: on a parcel still in the warehouse it holds the newest
  state's clock.
- The remarks (`observacion`) and places (`lugar`) are not read: a remark names the bag and the
  consolidation, and the place can be the client's mailbox name. Nor are the client, photos, values
  and tariff position.

## Limitations

- No reference from Smart Cargo Express is public. The found layout is a public record of another
  Helgasys firm's warehouse, one of the store trackings in a public mock of its webhook
  ([be-unbox](https://github.com/codesjedi/be-unbox/blob/782d08a1be0ac6b3bb40b672d58f1d0f7ded492d/src/helga/mock/webhook.data.ts)),
  kept in [fixtures/found.json](fixtures/found.json) without the client's and staff's names, the
  notes and the photo links.
- No public record shows a hand-off, a delivery or a hold, so those come from the page's scripts.

## Numbers

No public page shows a reference from Smart Cargo Express, so there is no rule. The adapter takes 4
to 40 letters, digits and dashes with a digit. Detection never offers the carrier: parcels reach it
by an explicit carrier.

## Links

The tracking page reads a reference from its `tracking_number` parameter and searches it on load,
so the catalog links the page with the number.

## Testing

`npm run test:carriers:live -- carriers/smart-cargo-express` asks for an invented reference and
expects not found. `SMART_CARGO_EXPRESS_TRACKING_NUMBER` set outside the repository also reads a
guide's states, and `SMART_CARGO_EXPRESS_UNKNOWN_NUMBER` replaces the invented reference.
