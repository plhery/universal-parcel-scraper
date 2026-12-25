# Melhor Envio

Melhor Envio is a Brazilian shipping platform: online shops buy labels from several couriers through
it (Correios, Jadlog, Loggi, J&T Express, Buslog, Azul Cargo, LATAM Cargo and others), and buyers
follow the parcel on Melhor Rastreio, Melhor Envio's tracker, under a code of Melhor Envio's own.
Tracked through the service behind that tracker.

## How it works

1. `direct`: `POST https://melhor-rastreio-api.melhorrastreio.com.br/graphql` with the `searchParcel`
   mutation melhorrastreio.com.br sends for a Melhor Envio code (tracker type `melhorenvio`), asking
   only for the fields the parser reads. No account, key, session or browser is needed.
2. `retry`: when Melhor Rastreio cannot be reached or hangs, the service is asked again once. The
   first try gets half of the budget.

- The answer is the parcel, the couriers' trackers it follows under the code and their events. The
  parcel must list a tracker under the whole code asked.
- A code Melhor Rastreio does not hold comes back as a null parcel, read as not found. A query it no
  longer takes comes back as HTTP 400 with GraphQL errors, read as a changed service. A 403 or a bot
  check is a challenge; a redirect is a changed service; a 404 or 410 means it moved.
- Recognition makes the same request.

## Notes

- Melhor Rastreio rewords every courier event and files it under one of its own flags (`ADDED`,
  `POSTING`, `POSTED`, `MOVEMENT`, `ONROUTE`, `DELIVERED` and others), which the event keeps as its
  code. A flag is coarse: `ONROUTE` also covers a parcel waiting for collection and a delivery put
  off, and the same title moves between flags. So the wording sets the stage first, then the flag.
  The vocabulary comes from the tracker's script and from live replies.
- A parcel left at a drop-off point goes to the platform's distribution centre, where the courier
  collects it: the parcel stays in transit at that collection.
- Every delivery failure has the same title, with the reason in the explanation under it: that event
  keeps both. Other events keep only the title, as their explanation restates it.
- The tracker copies the event that added the parcel under each of its trackers, a fraction of a
  second apart. An event of the same second, flag and wording is kept once.
- Event times are instants in UTC, as the schema states.
- The location is the courier's unit, or the town, as the tracker names it. A street address is not
  read.
- The courier whose tracker follows the parcel is named as its delivery carrier, by the names the
  site's script gives the couriers. The reply gives no number of the courier's own, and Melhor Rastreio
  relays its scans, so the courier's tracker is not asked about Melhor Envio's code.
- The estimate is a day, sent as its midnight in UTC. It is dropped once the parcel is delivered or
  goes back to its sender.

## Numbers

Melhor Rastreio's script tells Melhor Envio's codes from the couriers' by `ME`, nine or more
capitals or digits and two letters, and keeps `ME` out of the Correios layout. The codes seen read
`ME`, the year's two digits, seven capitals or digits and `BR`. `melhor-envio-1` names Melhor Envio
for that layout when the seven are not all digits, which leaves Correios's own `ME` codes alone. The
adapter takes any code Melhor Rastreio's script reads as Melhor Envio's.

## Links

`melhorrastreio.com.br/app/melhorenvio/{code}` opens the tracker on one code.

## Testing

`npm run test:carriers:live -- carriers/melhor-envio`, with `MELHOR_ENVIO_TRACKING_NUMBER` and
optionally `MELHOR_ENVIO_UNKNOWN_NUMBER` set outside the repository.
