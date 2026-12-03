# Oxperta Express

Oxperta Express parcels are tracked through the lookup its tracking widget makes.

Oxperta Express is a franchise parcel courier network based in Barberà del Vallès, near Barcelona,
with agencies across Spain. It sends parcels abroad through partners. Its site is
express.oxperta.com.

## How it works

1. `direct`: one `GET https://tracking-pro.oxperta.com/api/tracking/<number>`, as the widget on
   the tracking page asks. It needs no account, cookie, key or browser.
2. `retry`: a request that fails to reach the tracker, or hangs, is sent once more.

- A known number is HTTP 200 with the shipment: its state, delivery town, delivering carrier and
  scans oldest first. A number the record states must be the one asked; the widget falls back on
  the number asked when it is missing, and so does the adapter.
- An unknown number is HTTP 404 with `{"error":"Envío no encontrado"}`. A route the server lacks
  is a 404 too, as a page, so only that error is not found. A 400 is a failure, since the adapter
  refuses what the tracker's check would before asking, and a 429 is a rate limit: the tracker
  allows twenty lookups a minute.
- Recognition makes the same request.

## Notes

- The states and the widget's labels map to stages in [`statuses.json`](statuses.json). The widget
  puts `ENTREGADO_EN_PUNTO`, left at a pickup point, on its delivery step rather than on delivered,
  so it reads as ready for pickup. A scan's code stages it by the same map, else its wording does.
- As on the widget, an incident, as the state or as the newest scan's kind or code, heads the
  shipment as an exception. An alert is staged by its code like any other scan.
- A scan's clock comes without a zone and the widget prints it as it is, so it stays a wall clock, and a
  scan dated by its day alone stays a day.
- The delivering carrier becomes the delivery carrier only when it is a catalog carrier other than
  Oxperta and the number is one of that carrier's: the record gives no other number for it.
- The delivery town is kept as the recipient's address. No name or street is read.

## Limitations

- No scan place, estimate, weight or sender.
- The published example numbers have no record any more, so the found reply is synthetic.

## Numbers

Its tracking numbers, called localizadores, are eight to thirty letters and digits by the tracking
widget's check, and the published examples are sixteen digits. Sixteen bare digits fit many
carriers' numbers, so there is no rule.

## Links

`express.oxperta.com/seguimiento-de-envio/?localizador=<number>` opens one parcel.

## Testing

`npm run test:carriers:live -- carriers/oxperta-express` asks an invented number, or
`OXPERTA_EXPRESS_UNKNOWN_NUMBER` when set, and with `OXPERTA_EXPRESS_TRACKING_NUMBER` set outside
the repository also reads a known shipment.
