# Cargo2Lagos

Cargo2Lagos is the air freight service of Blue Line Shipping, a forwarder in Tucker, Georgia, that gives its customers a US mailbox and flies their purchases weekly to Lagos, Nigeria. The Track page of its site, cargo2lagos.com, links its TrackingPremium host as "Tracking", "Login" and "New Account".

## How it works

Its tracker is its host on TrackingPremium's multitrack, software that gives each forwarding firm
its own host. The shared reader in [Calidex's multitrack.ts](../calidex-courier/multitrack.ts)
reads `cargo2lagos.multitrack.trackingpremium.us`:

1. `direct`: `GET https://cargo2lagos.multitrack.trackingpremium.us/tracking/search?type=1&number=<guide>&user=0&recibo=0&guia=0&consol=0`,
   the Guía search the tracking page's script makes, without a session or the page's reCAPTCHA token.

The request carries a browser's User-Agent: the host's firewall refuses a client that names itself.
The reply repeats the guide number and is kept only for that guide. The host is set to English, so
its empty reference names the search "Shipment" where the Spanish hosts say "Guía". That reference
with no movements is the only not-found; HTTP 403 or 406 or a block page is a refusal. While the
platform has its page ask for a reCAPTCHA checkbox, the host answers a search without its token with
HTTP 400 `recaptcha_failed`, which the adapter reports as a challenge; otherwise it answers every
search.

## Notes

- Movements keep the month-first clock of the office that wrote them, without an offset. The firm ships from Georgia, so the catalog gives it New York's zone.
- Cargo2Lagos names its own movements, and none is public yet, so none has a stage and the status
  stays unknown with the firm's wording.
- The comments, package units and images beside the movements are not read.

## Limitations

- No guide from Cargo2Lagos is public. The found layout is read from Calidex's, and the live check
  covers the request and the not-found answer.

## Numbers

No public page shows a guide from Cargo2Lagos, so there is no rule. The adapter takes 4 to 40
letters, digits and dashes. Detection never offers the carrier: parcels reach it by an explicit
carrier.

## Links

The tracking page opens on an empty form and reads no guide from its address, so the catalog links
the page.

## Testing

`npm run test:carriers:live -- carriers/cargo2lagos` asks for an invented guide and expects not
found. `CARGO2LAGOS_TRACKING_NUMBER` set outside the repository also reads a guide's movements, and
`CARGO2LAGOS_UNKNOWN_NUMBER` replaces the invented guide.
