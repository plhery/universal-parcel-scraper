# Envíos hacia Guatemala

Envíos hacia Guatemala is a Miami mailbox service, with an office in Chiquimula, that sends purchases from the United States to Guatemala by air and sea. It shares its Miami office with [Envíos para Nicaragua](../envios-para-nicaragua/README.md) and [Envíos hacia Panamá](../envios-hacia-panama/README.md), each on its own host. Its site, envioshaciaguatemala.com, links its TrackingPremium host as "Ingresa" and "Abre tu casillero GRATIS".

## How it works

Its tracker is its host on TrackingPremium's multitrack, software that gives each forwarding firm
its own host. The shared reader in [Calidex's multitrack.ts](../calidex-courier/multitrack.ts)
reads `ehg.multitrack.trackingpremium.us`:

1. `direct`: `GET https://ehg.multitrack.trackingpremium.us/tracking/search?type=1&number=<guide>&user=0&recibo=0&guia=0&consol=0`,
   the Guía search the tracking page's script makes, without a session or the page's reCAPTCHA token.

The request carries a browser's User-Agent: the host's firewall refuses a client that names itself.
The reply repeats the guide number and is kept only for that guide. The platform's empty reference
with no movements is the only not-found; HTTP 403 or 406 or a block page is a refusal. While the
platform has its page ask for a reCAPTCHA checkbox, the host answers a search without its token with
HTTP 400 `recaptcha_failed`, which the adapter reports as a challenge; otherwise it answers every
search.

## Notes

- Movements keep the month-first clock of the office that wrote them, without an offset. Its mailbox office is in Miami, so the catalog gives it Miami's zone.
- Envíos hacia Guatemala names its own movements, and none is public yet, so none has a stage and the status
  stays unknown with the firm's wording.
- The comments, package units and images beside the movements are not read.

## Limitations

- No guide from Envíos hacia Guatemala is public. The found layout is read from Calidex's, and the live check
  covers the request and the not-found answer.

## Numbers

No public page shows a guide from Envíos hacia Guatemala, so there is no rule. The adapter takes 4 to 40
letters, digits and dashes. Detection never offers the carrier: parcels reach it by an explicit
carrier.

## Links

The tracking page opens on an empty form and reads no guide from its address, so the catalog links
the page.

## Testing

`npm run test:carriers:live -- carriers/envios-hacia-guatemala` asks for an invented guide and expects not found.
`ENVIOS_HACIA_GUATEMALA_TRACKING_NUMBER` set outside the repository also reads a guide's movements, and
`ENVIOS_HACIA_GUATEMALA_UNKNOWN_NUMBER` replaces the invented guide.
