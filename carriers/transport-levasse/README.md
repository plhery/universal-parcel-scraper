# Transport Levasse

Transport Levasse is a freight carrier in Lévis, Quebec, part of Globco, for same-day, dedicated and
full-load deliveries in Quebec and the Ottawa region. Globco's client zone, globco.com/client-zone,
links Levasse Transport's access to `transportlevasse.dsapp.io`.

Globco's tracking page still sends Levasse customers to a ProgressionLive portal, so a number given
there may not be on this host.

## How it works

Its tracker is its account on Dispatch Science, a dispatch platform that gives each courier its own
host. The shared reader in [Délivro's dispatchscience.ts](../delivro/dispatchscience.ts), described
in [Délivro's README](../delivro/README.md), reads `transportlevasse.dsapp.io`:

1. `direct`: `GET https://transportlevasse.dsapp.io/api/v1/orders/tracking/<order id>`, the request
   the tracking page's script makes, in English and without a session or token.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The reply repeats the order id and is kept only for that id. An order id the host holds nothing for
gets HTTP 404 with the platform's bare problem document, read as not found. A 404 without that
document or a redirect is a moved tracker, and a refusal or a browser check is a challenge.

## Notes

- Checkpoint wordings and order codes are the platform's, staged by its map in [Délivro's
  status.ts](../delivro/status.ts). Instants keep the offset the reply states.

## Limitations

- No order id from Transport Levasse is public. The found layout is read from Délivro's, and the
  live check covers the request and the not-found answer.

## Numbers

No public page shows an order id from Transport Levasse, so there is no rule. The adapter takes 6 to
40 letters and digits with at least one digit. Detection never offers the carrier: parcels reach it
by an explicit carrier or a link to its tracker.

## Links

`https://transportlevasse.dsapp.io/customer/<order id>` opens one order, so the catalog links each
order there and reads such links.

## Testing

`npm run test:carriers:live -- carriers/transport-levasse` asks for an invented order id and expects
not found. `TRANSPORT_LEVASSE_TRACKING_NUMBER` set outside the repository also reads an order's
checkpoints, and `TRANSPORT_LEVASSE_UNKNOWN_NUMBER` replaces the invented id.
