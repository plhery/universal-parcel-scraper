# Wayne Cargo USA

Wayne Cargo USA is Wayne Cargo's office in Doral, Florida, which sends air and sea cargo from the United States to Venezuela. Wayne Cargo's site, waynecargo.com, asks for the parcel's origin first and links this TrackingPremium host as "Localizar mi envío de USA" and "Solicitar recogida en USA". Parcels from Spain are [Wayne Cargo España](../wayne-cargo-spain/README.md)'s.

## How it works

Its tracker is its host on TrackingPremium's multitrack, software that gives each forwarding firm
its own host. The shared reader in [Calidex's multitrack.ts](../calidex-courier/multitrack.ts)
reads `waynecargollc.multitrack.trackingpremium.us`:

1. `direct`: `GET https://waynecargollc.multitrack.trackingpremium.us/tracking/search?type=1&number=<guide>&user=0&recibo=0&guia=0&consol=0`,
   the Guía search the tracking page's script makes, without a session or the page's reCAPTCHA token.

The request carries a browser's User-Agent: the host's firewall refuses a client that names itself.
The reply repeats the guide number and is kept only for that guide. The platform's empty reference
with no movements is the only not-found; HTTP 403 or 406 or a block page is a refusal. While the
platform has its page ask for a reCAPTCHA checkbox, the host answers a search without its token with
HTTP 400 `recaptcha_failed`, which the adapter reports as a challenge; otherwise it answers every
search.

## Notes

- Movements keep the month-first clock of the office that wrote them, without an offset. Its office is in Doral, so the catalog gives it Miami's zone.
- Wayne Cargo USA names its own movements, and none is public yet, so none has a stage and the status
  stays unknown with the firm's wording.
- The comments, package units and images beside the movements are not read.
- The Spanish and US offices are separate companies, each with its own host, so each host is its own carrier. The firm's own tracking buttons ask for the origin first in the same way.

## Limitations

- No guide from Wayne Cargo USA is public. The found layout is read from Calidex's, and the live check
  covers the request and the not-found answer.

## Numbers

No public page shows a guide from Wayne Cargo USA, so there is no rule. The adapter takes 4 to 40
letters, digits and dashes. Detection never offers the carrier: parcels reach it by an explicit
carrier.

## Links

The tracking page opens on an empty form and reads no guide from its address, so the catalog links
the page.

## Testing

`npm run test:carriers:live -- carriers/wayne-cargo-usa` asks for an invented guide and expects not found.
`WAYNE_CARGO_USA_TRACKING_NUMBER` set outside the repository also reads a guide's movements, and
`WAYNE_CARGO_USA_UNKNOWN_NUMBER` replaces the invented guide.
