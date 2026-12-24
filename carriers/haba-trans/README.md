# Haba Trans Logistique

Haba Trans Logistique ships parcels by air and by sea from Quebec to Abidjan. Its tracking page is
[haba-trans.ca](https://haba-trans.ca/).

## How it works

1. `direct`: `GET /api/track/<number>`, the request the page's `/suivi/<number>` view makes, gives the
   shipment's current status, mode, destination city, ship and estimated delivery dates, and its status
   changes, each with the instant it was written and the office's note. No session or account.
2. `retry`: the same request once more after a network failure or a timeout. The first gets half of the
   budget.

- HTTP 404 with the detail "Numéro de suivi introuvable" is not found: it is what the page shows for a
  number the tracker does not hold. A 404 with any other detail is a missing route, so the tracker is
  unavailable. Cloudflare's interstitial is a challenge, HTTP 429 a rate limit, and a reply that is not
  one shipment under the number asked a schema failure.
- The firm ships to Abidjan alone, so that city gives Côte d'Ivoire as the destination country.
- The recipient's name is read as the reply gives it, a first name and a masked surname, and the destination city as
  the address, which the reply repeats there. The sender is a private person too, and is not read.

## Numbers

Numbers are `HTL-`, the year and the shipment's digits. The tracker finds a number only with its
hyphens, so the adapter and the link put them back after HTL and the year (`number.ts`). The page's
examples are the public samples; the tracker answers them with history whose scans all fall at the same
time of day. There is no detection rule.

## Testing

`npm run test:carriers:live -- carriers/haba-trans` looks up the first sample in `numbers.json` and a
made-up number. `HABA_TRANS_TRACKING_NUMBER` and `HABA_TRANS_UNKNOWN_NUMBER` replace them.
