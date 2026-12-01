# Urgence Courrier Colis Cargo

Urgence Courrier Colis Cargo is a courier in Chicoutimi, Quebec, for immediate deliveries, transport
and warehousing in Saguenay, Lac-Saint-Jean, Chibougamau and the Côte-Nord. Its site, uccc.biz,
links its shipments and online search to `medexpress.dsapp.io`, and the tracker's logo is the
firm's. The host's name is not the firm's: Med Express of Quebec City runs its own portal.

## How it works

Its tracker is its account on Dispatch Science, a dispatch platform that gives each courier its own
host. The shared reader in [Délivro's dispatchscience.ts](../delivro/dispatchscience.ts), described
in [Délivro's README](../delivro/README.md), reads `medexpress.dsapp.io`:

1. `direct`: `GET https://medexpress.dsapp.io/api/v1/orders/tracking/<order id>`, the request the
   tracking page's script makes, in English and without a session or token.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The reply repeats the order id and is kept only for that id. An order id the host holds nothing for
gets HTTP 404 with the platform's bare problem document, read as not found. A 404 without that
document or a redirect is a moved tracker, and a refusal or a browser check is a challenge.

## Notes

- Checkpoint wordings and order codes are the platform's, staged by its map in [Délivro's
  status.ts](../delivro/status.ts). Instants keep the offset the reply states.

## Limitations

- No order id from Urgence Courrier Colis Cargo is public. The found layout is read from Délivro's,
  and the live check covers the request and the not-found answer.

## Numbers

No public page shows an order id from Urgence Courrier Colis Cargo, so there is no rule. The adapter
takes 6 to 40 letters and digits with at least one digit. Detection never offers the carrier:
parcels reach it by an explicit carrier or a link to its tracker.

## Links

`https://medexpress.dsapp.io/customer/<order id>` opens one order, so the catalog links each order
there and reads such links.

## Testing

`npm run test:carriers:live -- carriers/urgence-courrier-colis-cargo` asks for an invented order id
and expects not found. `URGENCE_COURRIER_COLIS_CARGO_TRACKING_NUMBER` set outside the repository
also reads an order's checkpoints, and `URGENCE_COURRIER_COLIS_CARGO_UNKNOWN_NUMBER` replaces the
invented id.
