# Calidex Courier

Select Calidex Courier and use its complete guide number. The adapter runs the Guía search of the [Calidex guest tracker](https://calidex.multitrack.trackingpremium.us/tracking/tracking). The carrier’s [tracking instructions](https://calidex.co/#rastreo) link this TrackingPremium tenant. The adapter confirms the guide in the response header and uses the corresponding top-level movement table.

The reader is [multitrack.ts](multitrack.ts), shared with the other firms whose tracker is their own TrackingPremium host; each brings its host and the stages of its own wordings. It sends a browser's User-Agent, because the host's firewall refuses a client that names itself with HTTP 406 or 500. The platform's empty reference with no movements is the only not-found, and it names the search "Guía", or "Shipment" on a host set to English; a 403, a 406 or a block page is a refusal. The page asks for a reCAPTCHA checkbox before each search, and the host answers a search without its token with HTTP 400 `recaptcha_failed`, which the adapter reports as a challenge: no guide can be read until that check is passed.

Calidex displays month-first local clocks. The adapter keeps them without assigning an offset to either side of the border. It retains the movement, date, and location and omits free-text comments, images and package details, whose units no recorded reply shows. `Disponible para retiro` marks pickup availability. The wording `Finalizado` closes the guide with no explicit delivery stage.

```sh
CALIDEX_COURIER_TRACKING_NUMBER=… CALIDEX_COURIER_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/calidex-courier
```
