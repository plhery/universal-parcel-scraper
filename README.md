<div align="center">

<img src="docs/assets/pip.svg" width="112" alt="Pip, a kraft parcel with a face">

# Universal Parcel Scraper

**Parcel tracking that asks the carrier directly, from your own machine.**

The engine behind [Peek](https://peektracker.com) ([GitHub](https://github.com/plhery/peek-delivery-tracker)), the open-source parcel tracker for iPhone, Android and the web.

[![npm](https://img.shields.io/npm/v/universal-parcel-scraper)](https://www.npmjs.com/package/universal-parcel-scraper)
[![CI](https://github.com/plhery/universal-parcel-scraper/actions/workflows/ci.yml/badge.svg)](https://github.com/plhery/universal-parcel-scraper/actions/workflows/ci.yml)
[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue.svg)](LICENSE)

<!-- GENERATED:summary -->
**5,500+ carriers** through **3308 dedicated adapters** and **5 universal fallbacks**

<sub>5539 catalog entries · 224 countries represented</sub>
<!-- /GENERATED:summary -->

[Try it](#try-it) · [Ways to run it](#ways-to-run-it) · [Benchmark](#benchmark) · [Carriers](carriers/) · [Add a carrier](CONTRIBUTING.md)

<img src="docs/assets/terminal.svg" width="840" alt="A terminal session: the detect command names UPS as the carrier of a tracking number, then the track command prints a parcel's scans with their stages">

</div>

Give it a tracking number. It finds the carrier, fetches the history from the carrier's own
site and returns the same JSON for every carrier. No account, no API key.

It is the tracking engine of [Peek](https://github.com/plhery/peek-delivery-tracker), usable on
its own as a command, a Node library or an HTTP server.

## Benchmark

<!-- GENERATED:coverage -->
In a benchmark of 100 carriers picked for shoppers in Europe, run on public tracking numbers anyone can recheck, dedicated adapters return history for **92**, rising to **95** with all fallbacks enabled. The best single aggregator returns 73. Histories whose scans cannot be placed in time, which the library does not use, would add 26 for Postal Ninja and 3 for Ship24.

<img src="docs/assets/coverage.svg" alt="Carriers with tracking history: This project, all fallbacks enabled 95, This project, dedicated adapters alone 92, 17TRACK 73, ParcelsApp 72, Ship24 59, Postal Ninja 34, UPU 11." width="760">
<!-- /GENERATED:coverage -->

[Method, carriers and every number's results](benchmark/README.md)

## Try it

Needs Node.js 24 or newer.

```sh
npx universal-parcel-scraper detect 1Z999AA10123456784    # offline: names the carrier
npx universal-parcel-scraper track YOUR_TRACKING_NUMBER   # asks the carrier
```

Add `--carrier dhl` when a number fits several carriers. Some carriers also want
`--postcode`, `--phone-digits`, `--house-number` or `--tracking-url`.

## Ways to run it

### Command line

```sh
npm install -g universal-parcel-scraper
```

```sh
parcel-scraper detect <number, link or text>   # which carrier is this? no network
parcel-scraper track <number>                  # the parcel's history
parcel-scraper recognize <number>              # ask the possible carriers which one knows it
parcel-scraper carriers                        # the catalog, with the ids --carrier accepts
parcel-scraper serve                           # the HTTP API
```

Output is JSON, so it pipes into `jq`. `parcel-scraper --help` lists the environment variables.

### Node

```js
import { createTracker } from 'universal-parcel-scraper/node';

const tracker = createTracker();
const { carrier, source, result } = await tracker.track({ number: process.env.PARCEL_NUMBER });

console.log(carrier, result.current_stage);
for (const scan of result.events) {
  console.log(scan.time, scan.location, scan.description, scan.stage);
}
```

`source` names who answered and `attempts` lists what was tried. With no history, `track()`
throws a `TrackingError` carrying both. [Runnable example](examples/node.mjs).

`language` (`'fr'`, `'de-CH'`) asks carriers that can word their scans in the reader's
language to do so; the others answer as usual.

Besides the scans, `result` carries what the carrier shows about the parcel, such as
`expected_delivery`, `weight_kg`, `destination_country`, the shipping service in
`service_name` or the duties and fees an import owes in `import_charges`. A scan whose carrier
asks the recipient to give a tax number, pay import duties or send customs documents carries
`recipient_action`, and scans dated alike carry `tie_order`, their order from the oldest.

### Browser

```js
import { parseTrackingInput } from 'universal-parcel-scraper';

parseTrackingInput('1Z999AA10123456784');
// { carrier: 'ups', confidence: 'high', candidates: ['ups'], … }
```

Detection has no Node imports and makes no requests.

A bundler that applies the `browser` condition gets a smaller carrier table, without the
canary's page or the carriers' search and help pages. Read those two with
`carrierPages(id)` from `universal-parcel-scraper/pages`, which a bundler puts in its own chunk.

A shop's tracking-page link, from parcelLab's `delivery-status.com` or its plugin, Narvar, AfterShip,
Sendcloud, ParcelPanel, Manhattan Active Omni, Shipup, Karla or Track123, a Shopify shop's order page, or Amazon's
short link to a Share tracking page (`a.co/d/…`), resolves to its carrier and number with `resolveShopTrackingLink(url)`, which makes a few
read-only requests; a parcel whose carrier tracks by the link itself, as Amazon's, carries it as `trackingUrl`. A resolution may carry a `session`: given
back as `{ session }` when the same link is resolved again, it asks as the same browser, as Shopify's order pages
open for five browsers at most. Given its words, `shopTrackingLink(url, words)` also
takes a mailing tool's click redirect worded like tracking ("Track your parcel") or like viewing the order ("View
your order"), whose redirects the resolver follows to the carrier's or the platform's link without loading that page;
a platform's page that names no parcel yet comes back as the resolution's `link`, to resolve later in its place.
`carriedLink(url)` hands back the address a link writes into itself, as Amazon SES's and DHL eCommerce's
`/lnk/` links do, up to two levels in and with no request, for an email's reader to read in the link's place.

For signed parcelLab orders, a server can pass an optional `onParcelLab(parcel, access, initial)`
callback to `resolveShopTrackingLink`. It receives a private capability for each unambiguous outbound
shipment, plus a sanitized result when the order already has recognized visible scans. The resolved
parcel list contains no capability. Treat the original link and unresolved links as private.
Number-only links, unsigned orders, returns and links with a postcode give no capability.
The resolver awaits the callback and ignores failures. Handle storage errors inside the callback.

With the owner's consent, keep the capability encrypted and bound to that owner and shipment.
Never log it or share responses between accounts. `refreshParcelLab(access, { signal })` returns
`ok` with a result, `empty` when no matching usable history is available, `limited` for throttling,
`unavailable` for a temporary failure or `expired` when access should be discarded. Consumers own
scheduling, backoff and deletion. Check permitted refresh intervals with the provider.
The reader accepts explicitly zoned timestamps and a conservative
subset of [parcelLab's status codes](https://docs.parcellab.com/docs/developers/data-elements/lifecycle-model/status-model).
It emits fixed descriptions and omits recipient fields, locations and free text.

### HTTP and Docker

```sh
parcel-scraper serve --port 8080
```

```sh
docker run --rm -p 127.0.0.1:8080:8080 ghcr.io/plhery/universal-parcel-scraper:$(npm view universal-parcel-scraper version)
```

```sh
curl http://127.0.0.1:8080/v1/track \
  -H 'Content-Type: application/json' \
  -d '{"number":"1Z999AA10123456784","carrier":"ups"}'
```

The server caches answers in memory and rate-limits callers. It has no database and never
polls. Images are tagged with stable release versions only, and `npm view` prints the newest
one. The image ships Chromium. Routes are in the [OpenAPI file](server/openapi.json) and
settings, such as `SCRAPER_TOKEN` and `SCRAPER_TRUSTED_PROXIES`, in [.env.example](.env.example).

### A browser that runs elsewhere

Set `TRACKING_CHROMIUM_CDP_URL`, or pass `chromiumCdpUrl`, to the DevTools address of a Chromium
that runs elsewhere, such as `http://127.0.0.1:9222` or a `ws://` URL. Browser lookups then
connect to it instead of launching the bundled one, one at a time. It is your browser with your
flags, not covered by our checks: carriers that check for robots may refuse it more often, and the
headed browser mode (`ROYAL_MAIL_BROWSER_HEADED`) and browser proxies cannot be used with it. An
open debugging port gives full control of that browser, so it must not be reachable from outside.

## What you can build with it

- A parcel-tracking app, like [Peek](https://github.com/plhery/peek-delivery-tracker).
- A [Home Assistant sensor](examples/home-assistant.yaml) for the parcel you are waiting on.
- Order status inside a shop or help desk, from any backend that speaks HTTP.
- Tracking numbers pulled out of shipping emails: `detect` reads pasted text and links.
- A cron job that pings you when `current_stage` turns `delivered`.

It answers one lookup at a time. Storing parcels and polling are yours.

## How it works

<img src="docs/assets/how-it-works.svg" width="840" alt="An input is detected offline and fetched by the carrier's dedicated adapter, or by a fallback you enabled when that finds no history or only part of it. Each scan's wording is filed under a stage, and the result is one timeline.">

**Fetching.** Adapters use plain HTTP where the site allows it. For sites that only answer a
browser, install `playwright-core sharp onnxruntime-web` and pass `chromiumPath`, or run the
[TRAWL browser service](trawl/README.md) and pass `trawlUrl`. Pass `userAgent` to name your
install to carriers.

**Fallbacks.** When an adapter finds no history, the lookup moves to the universal trackers
you enabled. When it finds only a current status or its newest scans, the tracker asks them
too and takes a fuller history that is not behind the carrier's. Only UPU is on by default.
Each one you enable receives the tracking number.

```js
createTracker({ providers: ['ParcelsApp', 'Ship24', '17TRACK', 'Ordertracker', 'Postal Ninja', 'Track718', 'UPU'] });
```

`track({ number, source: 'ParcelsApp' })` asks one enabled tracker alone, without the carrier;
the command line's `track --source ParcelsApp` does the same.

**Stages.** Carriers word the same moment differently. Every scan is filed under one stage:

<!-- GENERATED:stages -->
<img src="docs/assets/stages.svg" alt="DHL: Die Sendung wurde in das Zustellfahrzeug geladen.; Mondial Relay: En cours de livraison; Correios Brazil: Objeto saiu para entrega ao destinatário; Correos Express: EN REPARTO; Yamato Transport: 配達中; La Poste / Colissimo: DISTOU. All are filed under out_for_delivery." width="760">

The carrier folders record 37,563 such statuses, each filed under one stage.
<!-- /GENERATED:stages -->

Wording nobody recorded yet goes through a classifier that reads seven European languages.
[ARCHITECTURE.md](ARCHITECTURE.md) has the rest.

## Next to a hosted tracking API

| | Universal Parcel Scraper | Hosted tracking API |
| --- | --- | --- |
| Account | None | Sign-up and an API key |
| Cost | Your own compute | A plan or a per-shipment price |
| Who sees the tracking number | The carrier, plus any fallback you enable | The vendor, then the carrier |
| Updates | You poll | Webhooks |
| When a carrier changes its site | The adapter breaks until it is fixed here | The vendor deals with it |

## Privacy and limits

- A lookup sends the number to the carrier, with the postcode, tracking link, phone digits or
  house number when the carrier asks for one. Enabled fallbacks receive the number too, and any
  postcode you supply, never the phone digits or house number.
- No telemetry. Server logs hold route names and outcomes, never parcel inputs.
- This is scraping: carriers change their sites and turn away automated requests. Keep to the
  catalog's refresh limits and to the retry advice in errors.
- A scan time with no known UTC offset is returned as the carrier wrote it.

## Contributing

Each carrier lives in its own folder with synthetic fixtures and offline tests.
`npm run carrier:new` scaffolds a new one. See [CONTRIBUTING.md](CONTRIBUTING.md) and
[SECURITY.md](SECURITY.md).

## License

[PolyForm Noncommercial 1.0.0](LICENSE): any noncommercial use, as the licence defines it, is
allowed. A copy, changed or not, keeps the `Required Notice:` line at the top of LICENSE.

The carrier catalog and the tracking-number patterns, which apps bundle, are
[AGPL-3.0-only](LICENSES/AGPL-3.0.txt); [NOTICE](NOTICE) lists their files.

The optional TRAWL image is [AGPL-3.0](trawl/LICENSE). Credits are in [NOTICE](NOTICE).
