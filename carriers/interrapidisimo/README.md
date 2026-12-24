# Inter Rapidísimo

Inter Rapidísimo is a Colombian courier network that carries parcels and documents between its
offices across the country and delivers to the door or holds them at an office for collection.
Tracked through the requests its tracker at `siguetuenvio.interrapidisimo.com` makes.

## How it works

1. `direct`: the tracker's requests to `gateway.interrapidisimo.com`, with no cookie, key or
   browser:
   - `GET /ConsultaGuiasSTE/api/v1/Guias/ConsultarGuias?NumerosGuias={number}&altchaPayload=`
     searches the guide and answers with a session id (`guid`);
   - `POST /ConsultaGuiasSTE/api/v1/ResultadoConsulta/ConsultarGuias` with
     `{"idConsulta":"{guid}"}` returns the guide's summary;
   - `GET /ServiciosTrackingSTE/api/v1/EstadoTracking/ObtenerEstadoTracking?numeroGuia={number}`,
     with the session id as `Authorization` and the tracker's application number in
     `idaplicacion`, returns its milestones, oldest first.
   - While the guide waits at an office,
     `GET /ServiciosTrackingSTE/api/v1/ReclamarEnOficina/ObtenerReclamoEnOficina?numeroGuia={number}`,
     with the same headers, returns the office. It gets four seconds at most, and the guide is
     answered without it when it fails.

- The service answers in an envelope with a code. The search's "no results" codes, such as
  HTTP 404 with `STE024` for an unknown guide, are the only answers read as not found. A
  refused number format is a changed request, a 404 without the envelope or a redirect is a
  moved route, and the service's other refusals are inconclusive.
- The summary must name the guide asked.
- The page solves an ALTCHA proof of work before a search when its check is switched on, and
  sends an empty payload while it is off, as the adapter does. A search refused for the check
  (`STE033`), an Akamai block page and HTTP 403 are challenges.
- Recognition makes the same requests.

## Notes

- Milestones are dated `MM/dd/yyyy HH:mm:ss` without an offset. Inter Rapidísimo's network is
  within Colombia, which has one zone without daylight saving, so they are read in Bogotá time.
  Deliveries and rounds fall in the delivery window the reply gives.
- A milestone's description is the tracker's Spanish name, which stages it; the reply has no
  status code. "Esperando tu acción", after a failed attempt or an uncollected wait, is an
  exception.
- Milestones name no place. The reply names the origin and destination warehouses, so the
  warehouse milestones take that warehouse's town and department.
- The estimate is the summary's last day of delivery, dropped once the journey ends or when it
  is older than the newest milestone. The hours the page writes behind it (`franjaHoraria`) make it
  that day's window, but for a guide that waits at an office or was scanned after them.
- A guide made ahead of handover (`preenvio`) and without milestones is reported as not started,
  as the page shows it.
- The summary's destination, the recipient's town and department, is returned as
  `receiver_address`.
- The office a guide waits at, by its name or address and its town, is the `pickup_point`. The
  service no longer names it once the parcel is collected. The date beside it is the first day to
  collect the parcel, not the last, so there is no `pickup_deadline`; the office's hours are not kept.
- Warehouse addresses, the next milestone, the route map and the summary's origin, service and
  client codes are not kept. A returned guide's page asks one more request for the number the parcel
  goes back under, which the adapter doesn't make.

## Limitations

- No weight, service name or status code.
- The sender, recipient, delivery evidence and detailed history are shown only after a code
  sent to the sender or recipient.
- A guide returned to its sender ends at "Devuelto al remitente"; the return travels under a new
  guide, which the adapter does not follow.

## Numbers

Inter Rapidísimo tracks a shipment by its guide number (número de guía), which its home page
tracking field accepts as twelve or thirteen digits. Guides come in several series (700, 750,
760, 240…) and nothing else in the number points to Inter Rapidísimo. Twelve digits are
FedEx's and many other carriers' elsewhere, while in Colombia they are mostly Inter
Rapidísimo's, so a low rule suggests every twelve-digit run and recognition asks Inter
Rapidísimo about one only for a lookup from Colombia (`servedCountryLookupsOnly`). The
tracker's search takes any run of digits; the adapter takes guides of the home page's lengths.

## Links

The tracker `siguetuenvio.interrapidisimo.com/` followed by the number opens a shipment. The
former `interrapidisimo.com/sigue-tu-envio/?guia=` and `interrapidisimo.com/ExploradorEnvios/Views/?guia=`
pages and the first tracker on `www3.interrapidisimo.com` with `tbxNumeroGuia` also name the
guide.

## Testing

`npm run test:carriers:live -- carriers/interrapidisimo`, with `INTERRAPIDISIMO_TRACKING_NUMBER`
and optionally `INTERRAPIDISIMO_UNKNOWN_NUMBER` set outside the repository.
