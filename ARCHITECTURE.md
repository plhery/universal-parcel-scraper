# Architecture

One lookup goes in and one timeline comes out. The package answers a question about a single
parcel and keeps nothing afterwards. Accounts, parcel storage, polling, notifications and any
decision based on an earlier check belong to whoever calls it.

<img src="docs/assets/how-it-works.svg" width="840" alt="An input is detected offline and fetched by the carrier's dedicated adapter, or by a fallback the caller enabled when that finds no history or only part of it. Each scan's wording is filed under a stage, and the result is one timeline.">

## Where things live

- `core/` holds what every carrier shares: detection, the catalog, the result and status
  model, the error kinds, the step runner and the transports.
- `carriers/<id>/` is one carrier, complete.
- `providers/` holds the universal fallbacks and the rules that order them.
- `facade/` is `createTracker()`. `cli/` and `server/` are thin layers over it.
- `places/` turns the free-text location of a scan into coordinates.
- `generated/` and the catalog in `data/` come out of `npm run generate`. Edit the carrier
  folders, not those files.

## Entry points

- `universal-parcel-scraper` is safe for browsers. It exports catalog data, detection, status
  classification, input validation, result normalization and the provider-order rules, and it
  imports no Node runtime modules.
- `universal-parcel-scraper/node` adds the adapter registry, the transports, the telemetry
  hooks and `createTracker()`.
- `universal-parcel-scraper/pages` gives a carrier's search and help pages with
  `carrierPages(id)`, in Node and in browsers.
- Core reads the carrier table through the package's `#catalog` import. Node gets the whole
  table. A bundle built with the `browser` condition gets one without `canaryUrl`,
  `trackingSearchUrl` and `helpUrl`, so the main and app entries carry no page only a parcel
  screen or the canary needs. A browser reads those two pages from `/pages`, a module of their
  own that a bundler puts in its own chunk. `core/catalog/browserCatalog.test.ts` walks the
  static imports under each condition, and `npm run test:package` bundles the packed package
  for a browser. Detection and the carriers' names read days and countries from `core/time/day.ts`
  and `core/time/zones.ts`, so a browser that recognizes a number loads no date library.
- Node loads an adapter or a carrier's status map when it is first asked for, so a server starts
  without thousands of modules it may never use. The package's `#registry` and `#status-maps`
  imports give Node a copy of each list whose entries load on first use, which the build writes
  from the compiled one ([lazy-modules.mjs](scripts/lazy-modules.mjs)). A bundler, which sets the
  `module` condition, gets the compiled lists, where every module is an import it can follow.
- `universal-parcel-scraper/places` loads its gazetteer on first use.
  [Its README](places/README.md) explains how a place is chosen.
- `universal-parcel-scraper/data/*` exposes the generated JSON contracts.
- `universal-parcel-scraper/app` holds helpers shaped for the parcel app this package was
  extracted from: its parcel view, the carrier-name hints for provider results, the
  result-clock helpers its sync uses, carrier scan-identity policies, what a carrier's status
  map says about a scan and the country a scan's location names. It imports no Node runtime modules and has no backward-compatibility
  guarantee; coordinate breaking changes with the app. General-purpose tracking and catalog
  helpers belong in the stable entry points, even when the app is their only consumer.

A module the browser entry points load takes text helpers from `core/transport/text.ts`, never
from the transport index, which loads Playwright and sharp. The lint rule
[`scripts/eslint-browser-imports.mjs`](scripts/eslint-browser-imports.mjs) reports the import
that reaches the index, including one that newly loads an older module.

The package declares `"sideEffects": false`, so a bundler leaves out every module whose exports
a page does not use: a page that reads the catalog does not load the carriers' status maps. Code
a module runs as it loads builds that module's own values and never changes an import or a
global; [`scripts/eslint-import-time-effects.mjs`](scripts/eslint-import-time-effects.mjs)
reports such a change. The adapter registry lists its carriers by import for the same reason.

Core reads one carrier at a time (`carrierInfo`, `isAutomaticCarrier`, `trackingLinkRules`). The
tables of every carrier (`CARRIERS`, `SELECTABLE_CARRIERS`, `AUTOMATIC_CARRIER_IDS`,
`CARRIER_NAMES`, `TRACKING_LINK_RULES`) are for consumers and marked `@__PURE__`: a browser bundle
that names none of them builds none when a page loads it, which `npm run test:package` checks.

The stable entry points and data schemas follow semver: fixes are patches, additions are
minor, and breaking changes are major. Before 1.0.0, breaking changes raise the minor version.

## Carrier folders

Each carrier owns its catalog document, retrieval, pure parsers, status evidence and
fixtures, next to a README on how its site is read. Nothing about a carrier lives
outside its folder except the files `npm run generate` derives from it.

Scope follows the service and country, not the brand alone. Separate national services keep
separate ids, and shared number shapes remain ambiguous. A group-wide endpoint matching a
number does not establish a national carrier's ownership. Catalog presence, a dedicated
adapter and successful history retrieval are separate claims in the coverage data.

A carrier with no live official page is still an entry, tracked through the universal providers, or
by its adapter when the service behind the page still answers: `portal.noOfficialPage` says why,
`down` when its site no longer answers and `unknown` when no site of its own is known, and it gives
no canary, tracking, search or help page. The catalog publishes the marker as `noOfficialPage`, so
the apps can tell such a carrier apart and the weekly canary skips it.

A carrier's detection rules are tried in order, and the first that matches, checksum included,
sets its confidence. A narrower high-confidence rule therefore comes before a broader one; the
detection sweep fails when an earlier rule hides a high-confidence rule from every sample.
A `preferred` rule lists its carrier first among low-confidence suggestions. One that rests on
a check digit alone, its pattern a bare run of digits, gives way to a narrower preferred rule
the number also fits: FedEx's twelve digits to 4PX's waybills of 311.
A check digit known for one series of a format is a rule for that series, and an unchecked
rule after it takes the format's other numbers: Cainiao's `901` home-delivery numbers are
checked, its other `HD` numbers are not.

An adapter is built by a factory that receives an `AdapterEnvironment`. That environment is
its only way to the network, and no framework or app import is allowed. The registry creates
one adapter per process, on first use, so a carrier that fails to load cannot take the others
down with it.

Placeholder numbers never reach a carrier or a provider. Apart from a letter prefix and
suffix, these are six or more digits that repeat one digit or run straight up or down, such
as 123456789, or a run of nine or more with one digit after it, as a check digit would be. An
S10 item counts when its serial is one, which covers the UPU's own example. So does the
word EXAMPLE with digits around it, such as an app's demo parcel.
Many trackers keep test labels and stray scans under these numbers and show them to anyone
who asks, and providers merge them into one history. The registry's adapters,
`UniversalTracker.fetchSource()` and `amazonShippingEligibility()` refuse them before any
request: a lookup fails as `invalid_input` with reason `placeholder_number`, and recognition
answers unknown. Detection
still reads their shape, and `isPlaceholderNumber` lets a consumer refuse one at its own form.

A bank account is refused in the same places and with the same reason, since it is private and no
parcel's. `isBankAccountNumber` reads an IBAN by its country's length and layout and its check
digits. A number that a carrier's rule accepts stays that carrier's, so a Belgian IBAN is not
refused: it has the shape of a Royal Mail reference.

A carrier whose `tracking.linkToken` is true takes the token of the link that opens the parcel
as its number, as an [Amazon order](carriers/amazon-order/README.md) takes its Share tracking
link's. `universalPlan()` plans no provider for it, and `UniversalTracker.fetchSource()`
refuses it as `invalid_input` with reason `link_token`: the token is a key to the parcel, not a
number a carrier prints. Clients need not show it. A number of an Amazon token's shape, a UUID
with a letter among its digits, is refused the same way when no catalog carrier is named for it,
since an integration may pass on the number `parseTrackingInput` read from the link alone.

Some carriers' links hold the delivery postcode beside the number, and the carrier asks for both. The link rule
says where it stands (`postcodeParams`, `postcodePath`), and `parseTrackingInput` gives it as `postcode`, so nobody
types what they pasted. A text's other digits are never read as one. The postcode opens the parcel, so it is as
private as the number.

A phone number typed as a tracking number is read with the reader's country:
`isPhoneNumber(number, country)` holds a mobile number written as it is dialled there, such as
Paraguay's 0 and nine digits from an operator's range, or Kazakhstan's 8 and ten. Only formats
no carrier serving that country issues are listed, and a number that a rule of such a carrier, or
of one without a country, accepts with its check digit is never a phone number. Recognition asks
no carrier about one for that country hint, and a consumer can hold one back at its own form.
Without a country, or for a country with no listed format, nothing is a phone number.

A Brazilian CPF typed as a tracking number is read the same way: `isCpfNumber(number, country)`
holds, for Brazil only, a CPF with valid check digits that no check-digit rule of a carrier
serving Brazil, or of one without a country, accepts. A CPF is a person's tax id. Braspress's
tracker finds the shipments addressed to one, and no universal provider tracks it, so a consumer
can keep it away from them.

Shared text helpers accept strings and, for scalar codes and identifiers, finite numbers.
Provider identifiers are normalized whole before comparison; display-text limits must not
erase a different identifier's suffix. Numeric identifiers require an exact, nonnegative integer.
Adapters check required payload fields before projecting them; objects and arrays cannot
supply shipment identity, scan text or status codes.

Every adapter passes the caller's signal and budget into each request it makes. An adapter
names its client with the host's `userAgent`, never the runtime's default, and one whose
carrier only answers a browser keeps its own. `testing/adapterContextSuite.ts` holds both by
driving every registered adapter and provider against a transport that never answers.
`testing/adapterContextSource.test.ts` checks that each later request and wait takes the
signal too. Lookups that need the local Chromium share one browser, and each waits its turn
inside its own budget. A browser that runs elsewhere, reached at a Playwright or DevTools
address, usually leaves through a metered address, and each lookup's fresh context would
download a site's static files again: its contexts share the scripts, styles, fonts and
pictures they load, and the pages of frames inside a page, for each asking origin and as long
as their headers let a cache shared across sites keep them
([assetCache](core/transport/assetCache.ts)). A file that refreshes cookies its request sent
is kept without them, for contexts that hold them; one that sets a first cookie or a bot
manager's always comes from the site. A route an adapter adds reaches that cache with
`route.fallback()`; `route.continue()` goes to the network. Lookups at a private remote browser
wait in the shared queue too, unless the carrier gives the browser turns of its own (`ownTurns`)
because its volume would hold up the rest.

Browser and image dependencies load only when the step that needs them runs. Packaged
workers, models and geographic data resolve against their own module, never the caller's
working directory.

Adapters parse markup with `load` from [html](core/transport/html.ts), not from cheerio: it refuses a
page nested deeper than a browser nests one, which would hold the process, as a malformed reply.

An adapter declares its steps, for example `direct` then `trawl`.
Server-rendered tracking pages can use `trawlPageStep` after an identified browser
challenge. It opens the same whole-identifier address, rejects redirects and oversized
pages, and leaves identity and not-found checks to the carrier parser. A read the browser
service gave up for lack of time fails as `budget`. Rate limits and malformed replies do not
trigger it. In any browser step, a page the browser opened that answers 404 or 410 fails as
`transport`: the tracker is missing, not the parcel. An adapter whose carrier answers an
unknown number with such a page allows the status and reads it. HTTP recognition uses a browserless tracker instance.
[runSteps](core/runner/index.ts) runs them in order under one time budget. A later step runs
after a challenge, a transport failure or an inconclusive answer, and never after a definite
one. A step that lets its signal's deadline escape fails as `budget`. An adapter whose own read fails to reach the carrier or hangs can send it once more
through [networkRetry](core/runner/networkRetry.ts): the first try gets at most half of the
time left, so the retry fits in the budget, unless its read usually takes longer than half of a
short budget, as recognition's is: it then names that time and gets it, or all that is left.
An HTTP status or a reply is never sent again.
A read that opts into [fetchBounded](core/transport/boundedFetch.ts)'s own retry passes the
lookup's deadline with it. A pause that would reach it is not taken: a rate limit then fails
at once with its kind and `Retry-After` window, rather than when the budget runs out.
An adapter reads a `Retry-After` header with [retryAfterMs](core/transport/retryAfter.ts):
whole seconds, or an HTTP date unless the carrier only sends seconds, with a digit cap where it
has one. An adapter whose wait has its own cap, floor or default keeps its own reading.
An adapter reads AWS WAF's action on a reply with [awsWafAction](core/transport/awsWaf.ts) and
decides itself which actions and statuses are its challenge.
A server that sends its certificate without the intermediate is read through
[trustingIntermediates](core/transport/intermediates.ts) with the intermediate the adapter
keeps: over the global fetch through Node's HTTPS client, and through a host's own fetcher with
a dispatcher on each request that trusts Node's roots and that intermediate. A fetcher that
routes the host through a dispatcher of its own, such as a proxy, uses that one instead. The
process's trusted certificates never change.
A server that still sends a certificate that has expired is read through
[trustingExpiredCertificate](core/transport/expiredCertificate.ts) with the host and the
certificate's SHA-256 fingerprint, the same two ways. A chain Node verifies is used as usual.
Otherwise the expiry must be the only fault: the certificate is the pinned one, names the host
and serves a server, and each issuer up to one of Node's roots is a current authority that signs
the certificate below it. Any other fault refuses the connection before a request is sent, as a
transport failure. TLS sessions are not resumed, so every connection shows its certificate.
A direct step that a check only a browser passes refuses, such as Correios's Turnstile page,
can rest through [DirectRest](core/runner/directRest.ts): the carrier's lookups with a browser
service then skip it for a few hours, and the next one after that asks it again. Only that
refusal starts a rest, and a tracker without a browser service, such as HTTP recognition's,
always asks directly.

A check that turns away every browser Playwright drives, such as Speedy's Turnstile, can pass an
ordinary Chrome that the lookup only watches. [visitWithDevTools](core/transport/devtoolsBrowser.ts)
opens the page in a browser context of its own over the DevTools protocol, listens through the
Network and Page domains alone, never runs script in the page, and keeps the reply to the page's
request for the whole identifier. `parcel-scraper devtools-browser` runs that Chrome with a
window on a host with a display, and lets one session at a time through an unguessable path on
loopback, for a private tunnel to carry: set `TRACKING_CHROMIUM_PATH`, `DEVTOOLS_BROWSER_PORT` and
`DEVTOOLS_BROWSER_WS_PATH`, a private random path of 32 to 128 URL-safe characters after the
slash. Between sessions it replaces Chrome's start page now and then, since each lookup that connects
Playwright leaves something in it. The carrier's own variable names the endpoint, and a
refusal there passes the lookup to its `trawl` step.

A reCAPTCHA v2 checkbox, such as PasarEX's, is ticked in the same Chrome by
[submitRecaptchaForm](core/transport/devtoolsRecaptcha.ts) with trusted mouse input, Google's
frames read through the DOM domain. When Google asks for pictures it asks for the audio challenge
instead: the clip is downloaded in Google's frame, decoded to 16 kHz samples in a blank context of
its own, and heard by the speech service `SPEECH_RECOGNITION_URL` names
([speech](core/transport/speech.ts)). Google refuses audio to an address that asks too often, so
the carrier sets how many clips an address asks for in an hour and rests one Google refused.

A bot check can also close a carrier's page to the browser service, or to a local browser, for hours, for every number. The
adapters of the pages this happened to read them through [PageRest](core/runner/pageRest.ts): after
three refusals in a row the carrier's lookups leave the page for half an hour and fail at once as
challenged, so the adapter's next step or a provider gets the time; the first lookup after that reads
the page again. A refusal is never an answer about the number.

Such pauses and pacing live in the process. A long-lived host that restarts often can keep them
with `keepAdapterHolds(store)` from `universal-parcel-scraper/node`
([holds](core/runner/holds.ts)): each hold is saved as it starts, with its kind, a key holding no
address or secret, and when it ends, and the holds still running are taken up at start. A key's
saves go out one at a time, so that its newest hold is the one that stands. The
direct-step rest, the refused page's rest, USPS's outage pause and its private Chrome's rest, DPD Romania's rest from its tracker page,
PasarEX's rests of the browser service's address and of its Chrome's audio, Correios's read window and the numbers Cainiao had no record of for iMile are kept this way. A saved hold is never longer than its rule allows, and a
store that fails leaves the adapters as they are without one.

## A lookup

Browser route trials are opt-in. The shared transport helper assigns one alternate route
when a carrier's existing recovery starts and records route, attempt, verified connection
family and dated-history availability. It adds no attempts and does not decide which errors
are recoverable. The adapter keeps its identity checks, refusal rules and shared deadline;
the host supplies isolated services or private proxy credentials. A selected route does not
establish the connection family: only the socket does, otherwise telemetry says unknown.
A fallback route is opt-in too: USPS reads through its configured proxy only while the
carrier refuses the service's own address, and WanbExpress makes one read through its own
after a refused one. Each records its reads' routes the same way. A proxied read solves no
challenge.

A carrier that limits how often one address reads it paces its reads per egress with
`EgressPacer` (`core/transport/egress.ts`): a cap per window and a rest after a refusal. The
host may offer named egress pools in `AdapterEnvironment.egressPools`, built in Node with
`proxyEgressPool(urls, 'datacenter')`; an adapter then sends what its own address has no turn
for through the pool. Pools help only where the limit is per address. Poste Italiane uses
the `datacenter` pool.

`createTracker()` validates the input, its optional fields before recognition asks any
carrier. A number is four to forty letters and digits and normally holds a digit. Without
one it must be unbroken letters, at least six, that a carrier's detection rule claims: up to ten for
any rule, as on a GLS notification card, more only in capitals and for one that names a single
carrier, as Shippit's does. Such a number is never read out of pasted text, and the universal providers refuse it. Detection and recognition read the number
as typed, so a separator a rule needs, such as the dash in a PostLogistics reference, still
counts; adapters and providers get the normalized number. Normalization reads a letter O in an
S10 serial as a zero when the check digit then holds, since the serial holds only digits. It
drops the slashes of a NO LIMIT shipment number, which reads the same without them, and NO
LIMIT's adapter puts them back for its form. It also drops the slash MRW's receipts print after the office's five
digits; MRW's tracker knows the number without it. A Tiui folio keeps its hyphens when Tiui is
the carrier, a JRS Express reference, an airbill and its branch code, its hyphen when JRS
Express is, an IQ Fulfillment order reference the hyphen before its suffix when IQ
Fulfillment is, a ZMC Express reference its hyphens when ZMC Express is, and a Pošta bez hranic
package number its hyphen when Pošta bez hranic is, since their digits
alone do not give them back: `carrierTrackingNumber()` gives the
number as its carrier knows it, for consumers to store, and the same shape under another carrier
normalizes. A
postcode the carrier does not read goes to the enabled fallbacks only, since 17TRACK can ask for
one. Phone digits and house numbers reach only a carrier whose catalog entry
asks for them, never a fallback, and its adapter's errors never repeat them.
A number whose shape fits several carriers, or only
identifies an international postal item, is settled by asking the carriers that can recognize
it cheaply. A postal issuer is a lookup candidate, not proof of the delivery carrier.
So is a number whose issuer only universal providers track, or shows only on its own site, when
another carrier's preferred rule, with no check digit, fits it: Juxi Express's waybills name Juxi,
and DHLink, which carries some of them under that number, is asked. So is GOFO France about
Hipobuy's.
The tracker then tries the carrier's
dedicated adapter, and after that the fallbacks the caller enabled, in the coverage order.
Detection can list `origins` beside the carrier its high-confidence rule names: carriers that
follow some parcels under that carrier's number from an earlier leg, as Cainiao follows GOFO's
GFUS waybills, SXW Express Aramex New Zealand's `MX` labels and Lingdong International some of
Australia Post's article ids. While the carrier's answer holds
only the label, or the carrier knows nothing of the parcel, the tracker asks them before the
fallbacks; movement files the parcel under the origin, and the hand-off proposes the carrier. An
origin that cannot answer leaves the carrier's own failure standing.
A direct answer marked `summary_only` or `history_truncated` asks them too. The first
fallback with more scans that names no other carrier and is not behind the carrier's state
replaces it; another network of the carrier's brand (`gofo` for `gofo-fr`) is not another
carrier, and a scan relayed twice in two wordings counts once. Rows a fallback says another
carrier reported (`reporting_carrier`) are no scans of the carrier's and are set aside first: a
provider can file another parcel's trip under a number. A checksum-valid S10 number is
one postal item for every operator that carries it, so a fallback for it may name any of them.
A clock without an offset may be any instant from 14 hours before its wall time to 12 hours
after, so a history whose newest scan is older at every reading loses. A delivered or returned
answer needs the same stage, and an earlier stage never wins, unless the history also reached
the carrier's stage, no earlier than the carrier, with only scans of an earlier rank after it,
as with a scan uploaded after the delivery; the carrier's status then stays. An exception
against another stage, or another stage of the same rank, needs a newest scan that is later
at every reading. Two exceptions can be two problems, so the provider's must be no earlier at
every reading, as when it relays the carrier's own. The winner takes the carrier's own facts
it lacks, such as the estimate, destination, weight or who took the parcel, and the places the
carrier gives its scans where the copies of them name none, and `direct` keeps the carrier's
answer as it came. Otherwise, even when every fallback fails, the carrier's answer stands. Hosts that
route lookups themselves apply the same rule with `isPartialAnswer` and `fillPartialAnswer`.
UPU's register holds the posts' own scans of an item, its milestones without the stops between
them, so its rows join a truncated history rather than replace it, each with `relayed_by: "UPU"`.
Copies of the carrier's scans are left out, and the answer stays the carrier's (`source`). It takes
the state of a UPU row only when that row is the newest of both and not behind the carrier, or is
the item's end and the carrier's scans after it are transit scans within a day, uploaded late.
A host joins them with `joinPostalRegister`.
A carrier whose only rows are ones it holds back as written ahead of their clocks answers
without history, with the reason `written_ahead` and their clocks in `writtenAhead`. A
fallback's rows at those clocks, the same instant within a minute or the same wall time, are
copies of them and are set aside; a fallback left with nothing has no history either. A row's
wall time is its `time`, its `local_time` or the clock 17TRACK showed for it (`provider_time_iso`),
since 17TRACK gives a row's instant in UTC and a carrier keeping wall clocks names its clocks
without an offset. Hosts
apply `writtenAheadClocks` to the carrier's error and `withoutWrittenAhead` to each fallback.
A carrier that keeps other rows names those clocks in the result's `written_ahead`, and
`fillPartialAnswer` sets a fallback's copies of them aside before comparing histories. The
rows themselves stay in the carrier's words as `planned_events` on the result, or
`plannedEvents` on the error (`plannedEventsOf`), and a fallback that wins keeps them beside
its scans. They are steps the carrier announced, not scans: hosts may show them apart. A
provider's copies of a carrier that writes a record's whole feed as one script carry no
creation times: every one but the order's registration is set aside as the provider's answer
is read, and an answer left with nothing has no history (`written_ahead`).
An answer without history can name the hand-over in the error's `deliveryCarrier` and
`deliveryTrackingNumber`, as a result's `delivery_carrier` and `delivery_tracking_number` would:
a record can name the delivery carrier's number before any scan, or after it drops its own rows
for that carrier's. The tracker asks that partner, and when no source has a history its answer
is the result, with the partner as `source` and in `handoff`. Hosts that route lookups
themselves read the proposal with `noHistoryHandoff`.
An adapter that knows a reply field can hold a delivery estimate or slot it does not read yet
names the field in the result's `unread_estimates` (`core/result/unread.ts`) whenever a reply
fills it, so a host can keep the number for a capture that teaches the adapter its shape.
A named field holding a number, a boolean or text of up to 64 characters gives that value in
`unread_estimate_values` under the same path, so a host can follow a countdown from check to check.
The `countryHint` input is still accepted but no longer affects a lookup.
The `language` input, the reader's language as a BCP 47 tag, goes to the carrier's adapter
(`readerLanguage`). An adapter whose tracker words its scans in that language asks in it, and
the others ignore it. Stages come from codes, not from the wording, and the carrier's identity
policy lets a scan worded in another language keep its stored row.
One deadline and one cancellation signal cover the whole call. The answer lists every
attempt with its source and outcome.

A failure's kind says what a retry can change. `invalid_input` is a number the carrier does
not issue and `schema` is a reply that was not the expected shape, so neither is worth
repeating at once.

When its sources fail differently, the lookup reports the first kind in this order that one of
them gave: `input_required`, `budget`, `rate_limited`, `challenge`, `maintenance`, `transport`,
`schema`, `indeterminate`, `not_found`, `invalid_input`. An input a source asks for is the
caller's next step, so it leads, and the hint names the `field` and, when known, the `carrier`
asking. A deadline that ended the lookup comes next, since the sources it cut short said
nothing. A source that could not answer leaves another's miss unproven, so `not_found` means
every source that could take the number said so. The hint's `retryAfterMs` is the longest wait
a source asked for while it could not answer, and each attempt keeps its own. An input the
carrier's catalog entry requires and the parcel lacks is an `InputRequiredError` before any
request.

When a result names a delivery partner, the tracker also asks that partner's adapter. Its
answer comes back separately, checked against the number on its own and finished as a direct
lookup's answer is. Adopting it is the consumer's choice. A provider's answer names one only
by a number that the own rule of its newest scan's carrier claims, as a number Ship24 lists for
that carrier. A checksum-valid S10 item with no partner named proposes the post of the
destination country its answer reports, or for a DHL Paket parcel the partner that delivers
DHL's there, if that partner looks up DHL's number. When none is reported, a consumer may give
`deliveryHandoff` the country the parcel is looked up from, which stands in unless it issued
the item. It does not stand in for a post's own item whose first letter S10 does not give to mail
between countries, as `D` on CTT's: that item stays at home. For An Post, Lietuvos paštas and
Slovenská pošta, whose numbers for mail between countries also stand on items that stay at home, it
stands in once their own scans show the item leave the country. A `delivery_tracking_number` without a
partner proposes the carrier whose high-confidence rule claims it, else the only carrier serving that same country whose rule fits it
and whose adapter can look it up, such as iMile for its dated waybills on a forwarder's parcel to
Germany. Of several, it is the only one number evidence backs, then the only one at home there. An
importer's labels go to its own page, which follows them before the courier that delivers them. A
bare run of up to twelve digits proposes nobody that way, as too many carriers count that far. A
carrier's own answer already names as `delivery_carrier` the one of them that works in the
destination it reports and that the number settles ([partners.ts](core/catalog/partners.ts)): by a
high-confidence rule, as the only one there that number evidence backs, or as the only one there
that offers a number with letters.
Chinese forwarders copy the delivering courier's scans word for word, often without a field that
names it. When such a scan is a sentence couriers write of themselves, as "Arrived at USPS
Facility", the answer names that courier with `delivery_carrier_source: 'scans'`
([scannedPartner.ts](core/catalog/scannedPartner.ts)). `deliveryHandoff` asks it only about a number the
answer gives, as it does not find the parcel by the forwarder's.
AliExpress follows some parcels under the delivery carrier's own number and
names no partner for them. The partner is then the carrier that delivers in the destination
country Cainiao reports: the one whose high-confidence rule claims the number, unless it is an
S10 number, else the one carrier at home there whose rule fits the number beside AliExpress's.
Evri International's tracker is the reverse: it also finds a parcel by its delivery partner's
number, and that number stays the partner's. A universal provider that names the tracker for
a number another carrier's high-confidence rule claims hints that carrier, not Evri.
A sixteen-character label of three letters around one of Poste Italiane's parcel codes, as
Vinted Go and AliExpress give for parcels to Italy, proposes Poste Italiane with the code
alone, unless the answer names another partner.
When a partial carrier answer, or one without history, names the partner, the fallbacks leave
that lookup a third of the budget, at most 30 seconds. A fallback that runs out its share ends the
fallbacks, whatever the clock then reads.

A result's `service_name` is the carrier's own name for the shipping service the parcel
travels under, as its page shows it. It names the product only, never a status, the merchant
or the kind of parcel. The carriers whose `capabilities` list `service_name` fill it.

A result's `import_charges` are the duties, taxes and fees the carrier lists for importing the
parcel, in the currency's major unit: customs duty and import VAT in `customs`, the carrier's
own clearance fee in `carrier_fee`, and its lower price for paying online first in
`carrier_fee_online`, only while the carrier still takes payment online. A carrier that names one
sum only, its fee inside, gives it as `customs`. `paid` is set only when the carrier says;
`status_code` keeps its code. `payment_url` is the carrier's page for paying what is still owed, on
its own domain and only as its answer links it, never built from the number: it can name the
parcel, so a consumer that hides the number hides it too.
A provider's answer that lacks them takes the carrier's. The carriers whose `capabilities` list
`import_charges` fill it.

A scan's `recipient_action` says what the carrier asks the recipient to do before the parcel can
move on: `tax_id` give their tax number, such as Brazil's CPF or CNPJ, `duties` pay the import
duties or taxes, `documents` send customs documents. `normalizeCarrierResult` reads it from a short
list of whole customs wordings ([core/status/action.ts](core/status/action.ts)), so it holds for
every carrier and provider; an adapter may also set it from a code that says so, as UPS does. A
wording that mentions customs, a payment or a document without saying the recipient must act
sets nothing: a false alarm costs the reader more than a missed one. The scan's own `description`
is the carrier's request; a later scan means the carrier moved on.

A scan's `address_problem` says that the carrier could not deliver because the address is wrong or incomplete and
still holds the parcel, read from a list of whole wordings the same way
([core/status/address.ts](core/status/address.ts)). It is no `recipient_action`: some carriers take the right address
from the recipient, others from the sender only, which no scan says, so a consumer tells the reader what works at that
carrier. A scan's `appointment_needed` says that the parcel waits until its recipient books a day for the delivery
([core/status/appointment.ts](core/status/appointment.ts)); a missed delivery whose next round comes by itself sets
nothing, even where the carrier offers another day. Neither is set on a scan of the way back. A consumer that keeps
showing either over later scans can drop it at a scan `isRequestAnswered`
([core/status/answered.ts](core/status/answered.ts)) recognizes: the carrier has the address, the day or the
instruction it waited for.

Scans dated alike, to the second or by the same day alone, carry `tie_order`, their place among
them from the oldest: a carrier lists two scans of one second in the order they happened, which
their times cannot tell. `normalizeCarrierResult` reads it from the order of the answer's scans, newest first or
last as its other scans show, so an adapter that sorts scans keeps a tie in the carrier's
order, reversing an oldest-first list rather than sorting it; the shared provider result does.
An answer that dates every scan alike numbers none. A wall clock without a zone is compared only
with the answer's other wall clocks, read the same whatever the host's zone.

A scan with `timed_position: true` is a position the carrier's system posts on a timer while the
parcel rides a vehicle, not a handling of the parcel. Such scans come at a steady rhythm, SF
Express's long-distance truck (`310`) every four hours to the second, so a check for made-up
scans that looks for a regular rhythm leaves them out. An adapter sets it from a carrier code
that says so; `normalizeCarrierResult` keeps only `true`.

A scan's `return_state` says that the carrier takes the parcel back to its sender (`under_way`) or
no longer does (`called_off`). The way back is an `exception`, like any other problem, until the
sender has the parcel (`returned`): the state tells the two apart. `withReturnStates`
([core/status/returnState.ts](core/status/returnState.ts)) reads it into every carrier's and
provider's answer, from the return leg an adapter follows and from wordings that say it with any
carrier; an adapter sets it from a code whose words do not (`onReturnLeg` for the scans of a leg). A
refusal, a missed delivery, a hold or a return somebody asked for sets nothing until the carrier
says that the parcel goes back, and neither does a scan its carrier's map calls `returned`. A later
scan without it that is another movement goes on with the return; a round, a wait or a delivery to
the recipient ends it. When only the carrier's own status says it, an adapter sets the result's
`return_state`: the newest scan then carries it, and only an answer without scans keeps it on the
result. A carrier that never says when its sender has the parcel keeps `returned` from the start of
the way back, which would otherwise never end: [core/status/sentBack.ts](core/status/sentBack.ts)
lists these carriers, and `sentBack` in `/app` tells such a scan from one whose words say that the
sender has the parcel. A carrier leaves that list in the change that splits its two stages.
`returnState` in `/app` reads one stored scan the same way.

A result's `receiver_name`, `receiver_address`, `signed_by` and `pickup_code` hold what the
carrier shows about the recipient: the name the parcel is addressed to, the delivery address,
who signed for or took the parcel, and the code that releases it at a locker or point.
`courier_name` and `courier_phone` are the person who brings it, and end with the round they are on
unless the answer's words name them and only the field tells a host so (`hiddenByFieldAlone`);
`delivery_note` is the safe place, the neighbour or the instruction for its delivery. Adapters read them as the carrier gives them, masked
or not, and read a detail that stands only in a scan's words into its field as well, by the carrier's
own fixed wording: a host hides a scan that holds one of these values from people other than the
parcel's owner, and does not know a name it was not given. Adapters and universal providers keep a
scan's wording and place as the carrier gives them too. `hasPrivateDeliveryDetails` tells whether
they name a code, a door number or a signature, or a person, an address or a note behind a label that
says so ("Recipient:", "Courier […]", "Delivery note:"), for the carriers whose adapter reads no such
field: a host shows such a scan only to the owner.
`holdsCollectionCode` finds the codes alone. `withoutChineseMobiles` takes a courier's phone out
of the words those people read. `scanWords` gives a stored scan's words, beside its stage and its
place, as a result would show them now: it changes nothing in words it has read once.
`waiting_reason` is the sentence some carriers give beside the scans of a parcel with a problem, at
customs or missed at the door: why it waits and what the carrier, the sender or the recipient does
next. It ends with that stage, stays in the carrier's words and can name an address, so a host shows
it to the parcel's owner only.
An adapter drops none of these because they are personal: the person who reads them is the one
waiting for the parcel, and who took it, where it was left, the courier's name and phone, a
delivery note or the delivery's postcode answer "where is it?" when a parcel says Delivered and
is not there. A scan that names one keeps it in its words when the carrier writes it there. When an
adapter shows a scan under a short label or in English, the carrier's whole text goes in the event's
`original_description`. The sender's contact details and the staff numbers of a carrier's system answer
nothing and stay out, and a result has no field for a photo or a signature image.
A result's words are plain text ([plainWords.ts](core/result/plainWords.ts)): where a feed hands on
its web page's HTML, the tags go and the entities are read, while a carrier's own angle brackets
("<Route Diversion>") stay. DHL's bracketed link to the destination post's tracker goes too, and so
does the sentence that announces a link the feed gives apart, whichever carrier copies them. What a
line adds for its own sake goes with them, such as GOFO's support line and InPost's farewell, and a
sentence whose place, name or telephone the feed leaves empty or masked keeps the rest ("Delivered by"
is "Delivered"). A status key several systems send for words ("HEAD_SIGN") is read in words
([statusKeys.ts](core/result/statusKeys.ts)). Words carriers' systems misspell are spelt right, and an airport's or a
line's jargon is said plainly ([spelling.ts](core/status/spelling.ts)); the status maps read the words as shown, so
both spellings have one stage. A place is a town or a site with its country named once
([noPlace.ts](core/result/noPlace.ts)): a line's own site code ahead of the town, a label, a step told
there or a company's name goes, or the scan has no place. These rules know wordings, not carriers, so that every
line and provider that copies one reads the same, and a scan takes over the row stored before a rule.
Result normalization drops an e-mail address from scan words, places and `last_status_text`,
with the "to" or brackets around it: it says nothing about the parcel, and a scan's words go
wherever the history is shown. A name, an address or a note loses it too, with the phone or the
document number typed beside a person's name or in their address, and goes when it holds only a
stand-in ("N/A", "C2C") or signs; a doorstep in the signer's place (家门口) is the delivery's note ([names.ts](core/result/names.ts)). It also gives a USPS scan that a line or a provider copies with the
sentence USPS writes after it ("Departed USPS Facility -> Your item departed our USPS facility in …
on … at …") as its label, at the place the sentence names when the scan has none: the sentence
repeats the scan's place and clock. A sentence that says more, such as where a parcel waits, stays.
A USPS round that such a copy lists with each delivery USPS promised and without any ("Out for
Delivery, Expected Delivery by 9:00pm") is one scan, with the first promise listed, and gives
the estimate while the parcel is still on it ([round.ts](core/result/round.ts)). A copied transit
step with its forecast and without ("In Transit to Next Facility, Arriving Late") is one scan too, and
so are iMile's sentence under two headings and the two sentences Hermes records for a hub's sort at one
second ([repeats.ts](core/result/repeats.ts)).

A result's `pickup_point` is the point the parcel waits at for collection: its name, then its
address on the following lines. On a delivered parcel it is the point the recipient collected
it from. A parcel brought to the door has none, although some carriers still name a point
then. A parcel was collected there when its last movement before the delivery made it ready
for pickup; notices, problem reports and further delivery scans move nothing. Adapters apply
this with their carrier's own signals. Result normalization also drops the point whenever
the scans prove a door delivery: the last movement before the delivery took the parcel out
for delivery. A scan without a stage, or a history in which nothing moved, leaves the point
as the carrier gave it.

Chronopost reads its own credential-free tracking operation, including scans after export
and partner references. La Poste's unified feed can omit that history without a completeness
marker, so its fast success does not replace Chronopost's direct result: La Poste names
Chronopost as the delivery partner of an item the feed marks as Chronopost's. A checked Geopost
reference and explicit German destination propose a DPD Germany confirmation lookup.

Consumers with their own router can call `trackCarrier` from `/node` with an
`AdapterRegistry`, their configured `UniversalTracker` and a `StepRecorder`. It dispatches one
carrier lookup and leaves scheduling and provider choice to the caller. It runs the adapter as
`createTracker()` runs its direct lookup and a delivery partner's
([run.ts](core/adapter/run.ts)): a single-step adapter runs in `runSteps`, which records the
lookup, and the answer is normalized (J&T Express Germany's site codes, which lines that copy its
scans give as places, become the town a row of the same answer names beside the code, or no
place; J&T Express Australia's depots give none), then its planned scans are held back until due, lost
letters restored, local clocks dated, a UPU office of exchange's code ("DEFRAA") shown as its
town, repeats read once, late registrations and an unstaged newest scan read as no step back, a
USPS partner's rows written ahead of the parcel read as its pre-advice
([preAdvice.ts](places/preAdvice.ts)), a missed delivery whose address was corrected since read as on its way
([answered.ts](core/result/answered.ts)), and the pickup point and last day that the scans of a waiting or collected parcel name are read
where the answer has none ([waiting.ts](core/result/waiting.ts)), as in universal providers' answers. A network
that delivers in one country alone and never names it gives that country as the destination, except on a return
([homeDestination.ts](places/homeDestination.ts)). It and
`UniversalTracker` hand adapters and providers the normalized number, as `createTracker()` does: a number stored as typed, with a
letter O for a zero in an S10 serial, reaches them corrected. A caller that holds a delivery
estimate can pass it as `knownEstimate` with the `last_update` it came with: an adapter whose
estimate costs a request of its own, as
Mondial Relay's website does after its app, keeps it while its day is ahead and no newer scan
shows. An answer without an estimate says nothing about an earlier one; a carrier that states its
estimate no longer holds, without a new one, marks the answer `expected_delivery_withdrawn`. An estimate
ends with the delivery or the return, even when the carrier's reply still shows it. Until
when a waiting parcel can be collected goes in `pickup_deadline`, only as the carrier states it for
that parcel, as a day or as the days or hours its notice gives from its scan: a rule its site prints for every parcel,
such as seven days, is none, but for the 48 hours of InPost Poland's lockers. When its point is open goes in
`pickup_hours` ([pickupHours.ts](core/result/pickupHours.ts)), only as the carrier states it for that very point: days by
their date, and an ordinary week that counts for the seven days from `read_at` and tells no public holiday. An adapter with
`recordsSteps` reports its own lookup, so dispatch does not wrap its telemetry a second time. The errors a `StepRecorder` receives keep what
explains a failure, the tracking number, postcode or phone digits in a query or body included,
and no house number or credential where a serializer finds it: `UpstreamHttpError` and `UpstreamNetworkError`
redact credential headers, an address's user info and fragment, and the query parameters and
JSON, form or XML body fields named after credentials, house numbers or guest verification proofs. Structured
proxy fields and incomplete JSON bodies are redacted in full. A reply's body excerpt is read by name only. `CarrierError.reason` separates expected details,
such as Amazon Shipping's expired history, from transport failures. A record's error type is the
error's class name; a plain `CarrierError`, which an adapter builds to keep a failure's kind without
its cause, gives the class its kind stands for. An inconclusive error
for the carrier's own answer that it holds no history under the number, an empty result or
not-found notice, carries `portal_not_found`, so a consumer can tell that answer from an
outage; it does not make the parcel absent. `UNKNOWN_ITEM_REASONS` lists it with the other
reasons for such an answer. An answer without history from a carrier that lists
the shipment but holds no scan for it, as for one booked, announced or labelled, carries
`listed`: the carrier knows the number. A rate limit an adapter's own pacing imposes,
refused before any request, carries `self_paced`: the lookup sent nothing, so a consumer can
treat it as a deferral rather than the carrier's throttling. Invalid input carries `other_carrier` when the carrier's answer
names another carrier as the shipment's, so a consumer does not read it as a mistyped number.
Invalid input carries `wrong_number` when the carrier's answer says the number is wrong, such as
R+L's failed check digit or a format its tracker refuses, so a consumer can ask for the number
to be checked; a refusal of a postcode, a link or another detail carries none. An adapter
refuses a number of a shape it does not take before its lookup starts, with no reason.
A challenge names the stage that stopped it when
the adapter can tell: `api_denied` when the carrier refused the request outright,
`puzzle_missing` when no puzzle appeared, `puzzle_unsolved` or `solver_unavailable` when the
solver gave no answer, `verification_refused` when the answer was refused, and
`verification_unfinished` when time ran out before verification and tracking finished.
A transport failure carries `capture_missing` when a browser lookup submitted the carrier's
form and its reply never came back.

USPS barcode validation shares the carrier adapter's whole-identifier checks. A routing
barcode is `420`, the recipient's five- or nine-digit ZIP code and a 22- or 26-digit package
identifier, so 30 and 38 digits split one way and 34 digits two ways. The prefix is removed
when only one reading passes the check digit, or when both 34-digit readings pass and only
one has a Mailer ID that fits its channel. Otherwise the barcode has no identifier. Result
normalization applies the same rule to every number a result reports, so the delivery,
canonical and international numbers never carry the recipient's ZIP code: a routing barcode
keeps its package identifier or is dropped. Universal providers are asked for that package
identifier. A number of that shape without one is never sent to them, as typed or as either
reading: each provider step is inconclusive, `indeterminate` with reason
`usps_routing_barcode`, before any request. The USPS and DHL eCommerce adapters also ask for
the package identifier and reject a barcode without one as invalid input, so the lookup ends
inconclusive without a request. A 22-digit PIC whose channel, Mailer ID
and check digit agree selects USPS, apart from the families DHL eCommerce also tracks. A
routing barcode built on such a PIC selects USPS too, unless its ZIP+4 add-on starts with
92 to 94 and could open a 26-digit PIC instead. Other checksum-valid USPS formats prioritize
a candidate and still require carrier confirmation; for routing barcodes those are the 30-
and 34-digit forms Publication 199 defines. Detection and recognition read a routing barcode
as typed: outside that PIC rule, a bare identifier also fits other carriers' formats.

A postal item's number typed without the issuing country's two letters, two letters and nine digits
whose S10 check digit holds, is no carrier's as typed. `countryCompletedNumber` completes it with the
caller's country when detection then names that country's post with high confidence. Readers drop the
country of an item posted in their own country. The completed number is a proposal for the reader to
accept once that post knows it, never a rewrite: an item from abroad ends in another country's letters.
The parcel app does not offer it.

Recognition uses HTTP by default. Consumers can request `recognitionCandidates` with
`phase: 'browser'` after HTTP is inconclusive, then call the adapter's
`recognizeWithBrowser` under a separate budget. The catalog declares eligibility and rank, and
can name the numbers a browser lookup is worth, as DPD France's layouts;
recipient inputs exclude a candidate. A carrier that holds the parcel but shows it only with
the recipient's input knows the number: the adapter's `input_required` error carries the
reason `parcel_found`, and recognition answers known without an activity date. So it does for
an answer without history that shows the carrier holds a record of the number: `listed`,
`parcel_found` or `written_ahead`, or a record naming the delivery carrier or planned steps. An
answer with a reason of `UNKNOWN_ITEM_REASONS` is the carrier's answer that it shows no parcel
under the number: recognition answers unknown, as for a not-found. A no-history answer without a
reason fails, since adapters also give it for a record without rows. An adapter marks an answer
that settles nothing for it as `inconclusive`, and recognition fails on it: one its browser
confirmation reads further, as DHL Express's blank checkpoint and a package DHL eCommerce's
Webtrack lists without history, or a miss from a search that does not find every parcel by the
number asked, as DHLink's for a DHLink number. A carrier whose HTTP recognition cannot bind every number
its rules offer names the ones it can, and is only suggested for the rest: Saia's service never
sees a PRO's twelfth digit. Browser confirmation requires dated shipment activity, or the
carrier's word that it holds a record of the number, and returns the tracking result of dated
activity for reuse. Through an `AdapterRegistry`, that result is finished
for the carrier asked as `trackCarrier` finishes a lookup; an adapter's own `track()` answer is
not, and goes through `trackCarrier` or `createTracker()`. An ambiguous ten-digit number includes DHL Express among its direct candidates when its waybill check passes. Its
facility clocks are dated where the scan's location settles a zone and stay unresolved
elsewhere; Ship24 relays them with DHL's own offsets.
DHL Express's HTTP path uses its mobile guest API and includes the shared
application bearer. Application settings and authentication failures stay distinct
from a missing waybill; verification failures can recover through its public browser page.
Consumers can ask enabled universal providers during preflight and reuse those results
when saving, while retaining direct confirmation for carrier identity.
Shared tracking portals marked `detectFromNumber` preserve ambiguity when the
number suggests several divisions served by the URL, or prefers another division with
links on that host. When that division is the only one of the number's carriers with
links on the host, and has one for the page, the link names it. A country-specific portal
can still identify its own operation. A link marked `ownNumbersOnly` names its carrier
only for a number that carrier's detection rules offer; any other number it holds
is detected on its own. A link printed without its scheme, as text messages give
them, is read as a link only on a host a link rule names. In a link no rule reads, a run
mixing lower- and upper-case letters is a piece of a longer token, as a shop's
click-tracking links hold, and never a number: a carrier prints a number's letters in one case.
A link that carries the address it leads to in a query value, as a click redirect does, is read
through that address; its other query values are the redirect's own hashes and ids, set aside so
the text around the link does not read them either.
In prose, a number its label introduces ("Tracking number:", "Sendungsnummer") keeps the
carrier or brand the label names, by the words before it, between it and the number or as the
label itself ("DPD tracking number:", "N° de suivi DPD :", "FedEx:"), and so does a number that
ends a line starting with a carrier's name ("FedEx Fulfilled by … - Standard Shipping: …") when
its shape fits that carrier and no word before it names an order, phone, customer or price.
A label that a phone number or a shop's own number follows as often ("Track & Trace:",
"Sendungsverfolgung:", "Номер накладной") introduces only ten or more unbroken digits in a
carrier's shape that are no phone number. "Barcode:" and "Localizador:" introduce none: a product,
a ticket or a booking prints digits after them too.
An entry that is only a carrier's name and a number no carrier claims, either first, apart or
glued ("01234567890128DPD"), reads the same way when the number's shape fits that carrier.
A carrier a joining word names after the number ("01234567890128 from DPD", "… von DHL") reads
the same way too. Words typed after a number ("… on its way", "… and more") are no part of it,
though letters in capitals stay, as some carriers' numbers end in groups of them.
Detection then narrows to the carriers the name stands for and names the one the number fits,
or the one its shape prefers; a number surely another carrier's keeps that carrier.
A carrier whose short codes many other numbers share, as Airmee's six letters and digits, can mark
a low-confidence rule `namedOnly`. Such a shape is no rule detection or recognition reads: the
catalog publishes it apart, as `namedOnlyRules`, which clients that know no such flag skip, and a
code fitting it is read as the carrier's only where a label or line names the carrier beside it
and no rule of a named carrier takes the code (`namedOnlyCarriers`). The same code with no carrier
named stays unnamed.
A shop's own tracking page, run by a platform such as parcelLab
(`<shop>.delivery-status.com`, `versand-status.de`, or the shop's own page with parcelLab's
plugin, known by the keys its query gives it), Narvar, AfterShip, Sendcloud, ParcelPanel, Manhattan Active
Omni's self-service page, Shipup, Karla, Track123, ShipStation or Seven Senders, is no carrier's link. `shopTrackingLinks` finds such links in a text or an HTML email and
`resolveShopTrackingLink` reads each parcel's number and carrier from the link, or, for a
parcelLab link that carries only an order and its hash, from parcelLab's anonymous API, with
the shop's account read from its page or from a script the page loads from its own host. The
courier's own tracking link names the carrier when the catalog reads the same number from it,
then the platform's courier code unless the number is surely another carrier's, then the
number. Narvar's email links write the numbers into their signed token (`t=`), and AfterShip's
order links beside the order's token (`c_token=…&tracking-number=…`): both are read with no
request, as ShipStation's `trackshipment.shipstation.com/?carrier_code=…&tracking_number=…` is. A link that names no parcel says why: not found or expired, no number yet, refused,
rate-limited, unavailable or unsupported, as the other platforms' order links are: they need
the buyer's e-mail or postcode. Amazon's short links (`a.co/d/…`, `amzn.eu/d/…`, `amzn.asia/d/…`,
`amzn.in/d/…`), which the Amazon app's Share tracking button hands out, are asked once with no
cookie: a redirect to a Share tracking link names the amazon-order parcel, with the full link as
its `trackingUrl`, and any other address, as a product's, is never loaded. A Shopify shop's order emails link the order's page,
`<shop>/<shop id>/orders/<token>/authenticate?key=…`. Opening it signs the visitor in to that one
order through Shopify's customer account: the resolver follows its redirects as a browser does,
keeping each answer's cookies by domain and path, takes the account's hour-long token for the
order and asks the customer account API for the order's number, date, cancellation and fulfillment status and its
shipments' tracking numbers, carriers, carrier links and latest statuses only; a query the API refuses for one of
the order's own fields is asked again without them. Shopify shows them to such a visitor for three weeks in one browser, or
two weeks in at most five, so the resolution's `session` (the cookies and the account's
address) is what a later resolution of the same link takes back to ask as the same browser; it
visits the link again only when the session's token is refused. Past that window the API
refuses the tracking, read as not found. The resolver keeps no name or address.
Shipup's email and text links (`api.shipup.co/v1/notifications/tracking_link`, `shp.ai/…`) redirect to the shop's
Shipup page, `<company>.shipup.co/?trackerUuid=…`; the page starts Shipup's script with the company's public key,
which the resolver reads once per host and sends to Shipup's API with the tracker or order the page's query names.
Karla's links carry the order and its trackpage token, which is the API's authentication, on the shop's own page or
`app.gokarla.io/track/<slug>`; the shop's slug is read once per host from its page, which loads Karla's script with
it. Track123's page on a Shopify shop, `/apps/track123`, writes the numbers searched (`nums`), read with no request,
or the order and the buyer's email in base64, which its anonymous order query takes with the shop's myshopify domain,
read once per host from the page. ParcelPanel's page, `/apps/parcelpanel`, works alike: its emails sign the link or
write the order beside the buyer's email spelled backwards (`order`, `token`). Seven Senders' page,
`trackingpages.com/<page id>/<order>`, asks its anonymous API for the two ids of its path. The order there often looks like a
parcel's number and is none, so it is never offered as one, and the postcode some of these links end with is neither sent
nor kept. Each reply names the parcels' numbers, the platform's carrier code or name and the
carrier's link; returns are left out, and an order with no shipment yet is `no_tracking_yet`. Each also says where the
shop places the order and its shipments, which the resolution gives as `order` and each parcel's `stage`: the
platform's status codes map to six stages, from ordered to delivered or cancelled, and a code none fits, as a
return's or an exception's, gives none. An order stands at its least advanced shipment, or at the part not shipped
yet. A stage is dated only by a time that states its zone. It is the shop's account of the order, in its own words and
clock, so it never becomes a tracking event: a consumer shows it beside the carrier's history. Links that carry their number also go through `parseTrackingInput`, with
the carrier left to the number.
A shipping email's tracking button often opens a mailing tool's click redirect instead (Emarsys'
`nrd.php`, SendGrid's `ls/click` and `ss/c`, Mailchimp's `list-manage.com`, Klaviyo's
`klclick`, Salesforce Marketing Cloud's `?qs=`, Amazon SES' `awstrack.me`, Shopify's `/_t/c/`,
Attentive's `/e/c/`, SparkPost's `/f/a/`, as Narvar's emails carry it, the `/lnk/` links that end with their address in base64, as DHL eCommerce's
notifications do, Omnisend's `/ae/c/`, which end the same way,
and parcelLab's click counter on `versand-status.de`).
Every link of such an email, unsubscribing included, goes through it, so `shopTrackingLink`
takes one only with the link's words, its text or the words written before it, when they read
like tracking or like viewing the order ("View your order", as Shopify's order emails word it)
and neither they nor the address read like unsubscribing; words that also follow
a shop on social networks or offer free shipping don't count. The resolver follows its
redirects with no cookie, referrer or body read, for at most four requests. It stops, without
requesting it, at an address on the way that reads like unsubscribing or managing mail, as
Salesforce's subscription centre does, and at the first address that is no mailing tool's
without loading it: a carrier's link names its parcel by
the link rules, or, on a page of the carrier's own host no rule reads, by a number only that
carrier issues; a shop platform's link is resolved as above, and, when it names no parcel yet,
comes back as the resolution's `link`, to resolve later in the redirect's place; any other page
is unsupported.
Budbee's short links (`bdb.ee/<code>`, `budbee.com/s/<code>`) and the delivery link of Zara's emails
(`www.zara.com/integration/<digit>/tracking/<token>`) redirect to the parcel's page alone, so they are
followed the same way whatever their words.
bpost's emails link its tracker with the barcode encrypted (`itemCode2`): the resolver asks the
tracker for that item and reads its barcode alone.
Amazon SES, on `awstrack.me` or the sender's own host (`/CL0/<address>/`), the `/lnk/` links and parcelLab's counter write the address into the link, which is
read with no request; a shop platform's page written so is that platform's link, words or not.
`carriedLink` hands that address back, up to two levels in (an SES link that carries a `/lnk/`
link), for an email's reader to read in the link's place like any link, words or not. Following a
redirect counts as the reader's click in the shop's mailing statistics. A browser's fetch
hides where a redirect leads and keeps no cookie it is given, so these links and Shopify's order
pages stay unresolved there.
Consumers bound concurrency, cache answers and
decide when another check is due. `recognizeAll` passes cancellation and its budget to each
callback and discards late answers. A failed outcome that threw a carrier error carries its kind
and reason as `failure`: a reason of `UNKNOWN_ITEM_REASONS` is the carrier's own empty answer that
its adapter marked inconclusive, which leaves the carrier offered by its rule; a check without
`failure` threw no carrier error or did not answer in time.
Pass the earlier HTTP error as the browser method's third argument so the adapter retains
its recovery policy, including rate limits and malformed responses.

Callers can order eligible recognition candidates with a `countryHint` and aggregate
`priorities`. A provider's carrier hint and preferred number evidence come first, followed
by the country (home before other served countries), aggregate scores, a passing check digit
and catalog rank. These signals do not add candidates or confirm ownership. A carrier whose
`recognition` sets `servedCountriesOnly` prints bare runs of digits that carriers elsewhere
print too, so for such a run, when the country hint is none it serves or there is none, it is a
candidate outside the country (`outsideCountry`). A low-confidence rule can set
`servedCountriesOnly` for a shape printed elsewhere too, such as a shop's own number: a carrier
only such rules offer the number is outside the country when the hint names one it does not
serve. One that sets `servedCountryLookupsOnly` keeps its carrier to lookups from its countries:
a carrier only such rules offer the number is left out when the hint names another country or
there is none, unless a provider names it, and detection still suggests it. A low-confidence rule can set `lastResort` for a shape too weak to ask its carrier
beside the others, wherever the lookup comes from, such as a range another carrier's numbers
fill: TNT France's sixteen digits from 17 or 18 sit among Vinted Go's. A candidate outside the
country, or one only `lastResort` rules offer the number, is a last resort (`lastResort`): last
resorts come after all others, whatever the hint, and are asked only once every other candidate
has missed the number, never beside them, as a carrier knowing another carrier's number for a
parcel of its own stays unlikely to settle it.
`recognitionAskedCarriers` is the first `MAX_RECOGNITIONS` of that order, last resorts apart.
`createTracker()` asks those first, the next `MAX_RECOGNITIONS` only while none asked so far
knows the number and the budget lasts, and last resorts in rounds of their own after them.
With `repairs`, a number no carrier's rule takes also brings the forwarders of waybills one letter slip
away from it ([core/detection/letterRepairs.ts](core/detection/letterRepairs.ts)): the digits as typed, and in a fixed layout one letter
left out, one too many, two swapped or one typed for its neighbour. Only carriers whose tracker says
when it knows no parcel are listed. The candidate carries the waybill as `repaired`; through an
`AdapterRegistry`, its adapter is asked about that waybill, at recognition and at every later
lookup, and the result names it as `canonical_tracking_number`, so a wrong guess shows. `recognizeAll`
lets one such candidate be known, once all of them were asked together and the others have
answered: two that know theirs tell nothing. `createTracker()` asks them. Detection and
`recognitionAskedCarriers` leave them out, since a guess is nothing to name to a reader.
`settleRecognition` sets aside an answer quiet for 60 days, taken for an older parcel that
reused the number, and a delivered or returned one (`finished`) quiet for 30: a run of digits
many carriers print finds a stranger's finished parcel. An answer without an instant is dated
by its local clock (`lastActivityLocal`); one without any clock counts only when no dated answer is recent.
It takes the only carrier that knows the number. When AliExpress and a
delivery carrier both know it, the number is the delivery carrier's and AliExpress started
the journey, so it takes AliExpress. A carrier that does so for one shape of a partner's numbers
(`core/catalog/origins.ts`) is marked as `origin` in the candidates and taken the same way: 4PX for
Emile's barcodes, Freightways Global for Post Haste's import labels, Vinted Go for GLS's parcel
numbers. Otherwise it takes the only one number evidence backs,
unless that evidence is a check digit alone, its rule a bare run of digits, and another
carrier that knows the number passes a check digit of its own (the candidate lists them as
`checkDigitPeers`): DHL Express's waybills and ACS's vouchers share theirs. When all that know it are one brand's networks, it takes one that tracks without the user's
input, then the one serving the country hint (each candidate carries the match as
`countryMatch`), then the highest rank. Other unrelated carriers stay a choice. While a
carrier number evidence backs has failed without saying it holds nothing under the number
(`not_found`, `invalid_input`, `input_required` or a reason of `UNKNOWN_ITEM_REASONS`), and answered no other
ask, neither the only answer nor a brand's pick is taken when the evidence leaves it out and
it is not among the backed carrier's `checkDigitPeers`: the parcel may be the backed carrier's.
`recognitionNumberShape` retains only character classes and run lengths for private
aggregate analysis. Keep direct-confirmed live inputs outside Git; repeated observations
of one number do not establish independent evidence.

Some checksums are inferred from public samples. `checksumRejections` names, by their
`carrier.json` ids, the rules whose pattern fit a number but whose checksum failed when
that kept their carrier out of the suggestions. A consumer that later confirms one of those
carriers for the number can count the carrier and rule, without the number, to find a
check that real numbers fail. Where the carrier's adapter applies the same check before any
request, that confirmation cannot happen, so a provider naming that carrier for the number
does not propose it, even when another carrier's high-confidence match kept a low-confidence
rule out of `checksumRejections`. FedEx's adapter does not apply its 12-digit check, but
every public FedEx number passes it and providers name FedEx for DHL Paket numbers that fail
it, so such a name does not propose FedEx either.

After building, `node scripts/analyze-recognition.mjs --input <private.jsonl>
--output <private-priorities.json>` reads rows containing `number`, `carrier` and
`confirmation: "direct"`. It discards conflicting labels, reports independent holdout
coverage and emits scores only for shapes with at least twenty distinct confirmations
and carriers with at least five. Its output contains no numbers or prefixes. Consumers
own this evidence and decide when to reload it; it does not alter detection rules.

## Status model

Every scan ends up with one stage from [stages.json](data/stages.json), and `stage_source`
says how it got there:

- A stage the adapter declared from the carrier's own codes wins.
- A scan without one goes through the shared wording classifier in
  [core/status](core/status/wording.ts).
- A scan no rule matches takes the caller's fallback.

Adapters retain `stage_source` when they classify wording before returning a stage.
Explicit carrier vocabularies and provider codes use `carrier_map`; text rules use
`wording:<rule>`, and unmatched text uses `none`. Resolution preserves that source,
including on `pending` events. A scan the adapter left without a stage gets the classifier's
source too, and `stage_inferred: true`, so a consumer can tell the scraper's guess from the
adapter's own wording rule. Universal summaries carry `current_stage_source` from
the event that establishes the current stage. Consumers can review wording and
fallback decisions without mistaking them for explicit maps. `resultStage()` reads a result
that states no status by its newest scan with a stage, unless that scan is a delivery or a
return the newer scans without a stage may have undone. Every adapter's answer reads the same
way when it states neither status nor stage, as one whose status comes from a newest scan its
map does not know: one new code does not blank the parcel, and that scan keeps no stage, so
its wording stays open for review ([unstaged.ts](core/result/unstaged.ts)). An adapter that
reads the stage from its own scans and lets a newer scan without a stage undo a delivery or a
return takes it with `leadingScan()`: a notice its map says moves nothing, mapped to `pending`
or left without a stage on purpose, is passed over, so a delivery stands under it. The day a
flight or a ship is expected ("预计12.18日起飞", "Flight ETD Dec 18.") is such a notice at every
line out of China and from the universal providers, in whatever layout their staff typed the
day, unless the line's own map says otherwise; after a step ("航班起飞，预计18号落地"), the row
is that step ([forecast.ts](core/status/forecast.ts)).

A registration (a label created, data received, a pre-advice) dated after a scan that moved
the parcel is no step back: a partner's label or a line's order row is often written once the
parcel is on its way. Every adapter's and provider's result reads it as in transit, even right
after an acceptance, since a label is not one, with the source `carrier_map`. One dated first,
or within a minute after the first movement, stays registered: a provider's copy dated seconds
after the scan it came with is that scan's record ([registration.ts](core/result/registration.ts)).
One that repeats a registration from before the movement word for word, under the same code, is
that registration told again: a notice on the stage the parcel had, with the source `none`.
Scans are compared by their instants, or by wall clocks in a history with no instant. A customs
filing, a problem or a scan no rule read is not a movement. A result whose current stage is
registered for its newest scan, a registration after a movement, is in transit, or accepted when
that registration is the record of the acceptances that are the parcel's only movements.
A provider's history joins several networks' legs, each wording its own receipt as an acceptance.
Past the first movement's minute, an acceptance a provider's wording rules read is a hand-over on
the way, in transit; one a carrier's map reads keeps its stage ([acceptance.ts](providers/shared/acceptance.ts)).

A step a carrier records again within minutes is read once: every adapter's and provider's
result leaves out a scan with an earlier scan's wording, place and stage at most ten minutes
after it, as a gateway that scans one departure several times writes, unless a scan of another
stage came between them ([repeats.ts](core/result/repeats.ts)). The first record stays, so a
stored scan keeps its identity as the carrier adds copies. A scan listed twice in one minute,
with its place and without, then keeps the one with the place (`withoutPlacelessCopies`), when
the match is unique both ways; so does one listed twice at one instant, at a town and at only that
town's region or country. Before all that, a universal provider's
answer that lists one scan twice in one minute, from two of the networks it reads, once to the
minute and once to the second, keeps the copy to the second (`withoutMinuteCopies`): the same
wording apart from case and spacing, the same stage, places that agree or one left out, and a
match unique both ways. The copy keeps its place, or takes the other's when it gives none.
Answers of different providers are not merged. The app exports the rule, so stored rows of one
provider can be read with it again.

Some trackers write one scan as two sentences, seconds apart: Mondial Relay's site takes a parcel in
and is "processing" it, YWE names a facility by its code and then by what it is to the parcel. The
sentence that says less is left out of every adapter's and provider's answer, since forwarders and
universal providers copy both. [twoWordings.ts](core/result/twoWordings.ts) lists the pairs; both
sentences need the same stage and place, at most a minute apart. A pair that tells two steps is not
listed, even when both always come together.

Each carrier's `statuses.json` records the codes and wordings seen from that carrier and the
stage each one means. [CORPUS.md](CORPUS.md) describes those records.

An adapter prefers the carrier's own English, through its locale or an English endpoint. A
carrier with none can show an entry's `english` in place of a wording it gives only in another
language ([english.ts](core/status/english.ts)): the stage still comes from the carrier's
wording, the map answers both, and `translatedScanPolicy()` lets the English scan take over the
row the app stored in the carrier's wording. A wording without known English keeps it.

A common scan can also name a template whose text every language the app shows has
([templates.ts](core/status/templates.ts)). `scanTemplate()` in the app entry gives a scan's
template and the language of the carrier's wording, so the app shows the template to a reader of
another language and the carrier's own words to the rest. It looks at the entries of the carrier's
`statuses.json` that name one, by provider code, wording and then the words around a place, and
last at the wordings that name the same template with other carriers, a Chinese one also without
the offices it names in 【】, and one in another language at any site it names, with the 【】 or, as
results show it, without them. Where one carrier in five or fewer names another template for a wording,
the rest settle it; a wording that means one step at one stage and another at the next, as "Shipment
arrived at facility" accepted or in transit, takes the template carriers agree on at the scan's stage.
An entry that another entry's code or words around a place would tell
as another scan comes first with both its code and its wording, and gets no template where it names
none. The scan's stage, which the call can leave out, then settles what words alone leave open: a
parcel only announced takes no template that has it received or moving, and on its way back to the
sender a round, a wait or a delivery is the sender's. A delivery no entry says more of than that the
parcel is delivered takes the template of the handover its words tell
([deliveredTo.ts](core/status/deliveredTo.ts)): a neighbor, the reception, the mailbox, a locker, the
door, or somebody at the address. Words in two languages come with the language `und`, so every
reader is shown the template. The texts are in [data/scan-templates.json](data/scan-templates.json), which the apps bundle.

A carrier can declare a `statusMap` next to its map in `status.ts`: the stage its map gives
one provider code and wording, and the codes and wordings it leaves without a stage on
purpose, each with a note. A scan of the carrier's own that moves nothing, such as a note on
the record or a request, is mapped to `pending` rather than left without a stage: a consumer
reads a scan without one by its wording or as in transit. [statusMaps.ts](core/catalog/statusMaps.ts) registers them by
adapter, so Delivengo reads La Poste's. `statusMapAnswer()` in the app entry asks them the
way the app keys the wording it reviews: carrier, provider code, and the wording in
`normalizeStatusWording()` form. It answers `mapped` with the stage, `intentional_gap` with
the note, or `unknown`. A gap without a code covers only wording that came without one, a
gap without wording covers every wording of its code, and the map's `gapNote` names the gaps
it cannot list one by one, such as notices that carry a date. The answer reads the code and
wording alone: a stage that depends on the rest of the reply, such as a DPD scan staged by
its enumeration twin, is `unknown`, and so is every scan of a carrier without a declaration.
The app files the scans a universal provider relays under the carrier `unknown`. Their map is
the reading the providers give a scan ([providers/status.ts](providers/status.ts)): a 17TRACK
sub-status where it outranks the wording, else the wording rules every provider applies,
which put their own vocabulary around the shared language rules. A scan neither its code
nor a rule stages is `unknown`, except notices that are no scan, such as Chronopost's notice
to the recipient or SEUR's delay, which are left out on purpose, and a leg 17TRACK files under a
return's code, whose stage depends on the answer, which is a gap. After a release the app can ask it about every open review entry and close
those the map now stages or leaves out on purpose, under the version it runs.
A provider that names the service behind each scan, as Postal Ninja does (`reporting_carrier`),
stages the scan by that carrier's map when the map declares that it reads wording without a code
whole (`wholeWording`), with the source `carrier_map` (`relayedWordingStage()`). A map that reads
such wording by keywords is left out: a relayed sentence can carry its words in another sense.
The `unknown` map cannot tell those scans apart, so it can read them otherwise.
A carrier whose own answer reads the scans after a return began as the trip back, as USPS's
does, declares it on its map (`returnTrip`). A provider's answer for that carrier then reads
the scans from the oldest one the map reads as the return the same way, with the source
`carrier_map` ([returnTrip.ts](providers/shared/returnTrip.ts)). So does a relayed history in which JD says it stopped
the parcel and is sending it back, since its hubs' scans on the way back read as those on the way out.
A word one carrier uses in a sense of its own, which the shared rules leave open or read
otherwise, is a scoped rule ([core/status/scoped.ts](core/status/scoped.ts)): the carrier, the
providers whose copies it reads when only some relay the word so, the whole wording and the
stage. A provider's scan belongs to the carrier it names (`reporting_carrier`), else to the
parcel's carrier (`discovered_carrier`) when the provider names no other. The rule outranks the
shared rules, never a carrier's map, and gives the source `wording:provider`. Everywhere else,
the `unknown` map included, the word keeps the shared reading.

Some carrier categories cover several milestones. Exact carrier labels refine those cases;
explanatory reasons and future delivery instructions do not establish a new milestone.
A delivery still to come (a forecast, a notice, an instruction or a duty-payment condition:
"will be delivered", "sera livré", "wird morgen zugestellt", "sarà consegnato", "será entregado")
is no scan. The classifier reads only the rest of the sentence, so a notice alone takes the
caller's fallback with `none` and never steps a parcel back to registered. A row a tracker
wrote well before its own clock, as forwarders that write a whole timeline when an order is
created do, is a forecast too, and the adapter leaves it out, along with a fallback's copies
of it when nothing else remains. A carrier that enters some scans at their planned time, such
as a departure at its schedule, has an adapter with `plannedScans`: its scans dated more than
five minutes after the lookup are held back until they are due, and a held delivery takes
`delivered_at` and `signed_by` with it. A scan dated by its day alone is due when that day
begins on the carrier's home clock, where a host starts it. Other scans dated ahead keep
their time for the host to flag. A tracker whose plan writes the delivery round and the delivery,
which no scan follows, holds those back as written ahead whatever their clocks
([`written.ts`](core/result/written.ts)), and providers' copies of them are set aside
(`PLANNED_DELIVERIES` in [`scripts.ts`](providers/shared/scripts.ts)).
Customs that cleared or released a parcel puts it back in transit; holds, inspections,
submissions and a clearance still to come or negated stay `customs`. An export clearance or
declaration started or under way is a routine step before the flight and reads `in_transit`,
unless customs holds, inspects or detains the parcel there. A customs problem is an
`exception`.
Universal providers preserve Posti's handling labels, where registration can record repeated
physical handling rather than electronic pre-advice.

A culture's short date can drop the leading zero of a day, month or hour, which samples
dated from the 10th, in October to December or from 10:00 hide. A parser pads such a field
with `paddedDate()` ([fields](core/time/fields.ts)) before matching it against two digits,
and `zonedTime()` reads `dd`, `MM`, `HH` and `hh` with one digit or two.

A scan that promises "the next working day" without naming it gives the expected delivery through
`workingDayAfter()` ([workingDays](core/time/workingDays.ts)), which knows national holidays, not a
region's.

`resolveResult()` exposes an `instant` only for a scan clock with a verified UTC offset.
Local clocks keep their original fields. An adapter puts a clock whose zone the feed does
not establish in `local_time`: a consumer reads an offset-less `time` in the result's zone,
else in the carrier's catalog zone. A wall time the clocks repeat when they go back reads as
its first occurrence in every season: Luxon would pick by the season the code runs in, so a
parser reads a wall clock in a zone through `firstOccurrence()`, which lint enforces, unless
it keeps that hour in `local_time`. Node lookups (`trackCarrier()`, `createTracker()` and its
delivery partner's) then date such a scan on a deduced zone with `dateLocalClocks()`
([places](places/README.md#clocks)): its place, the leg the parcel was on, the destination
the carrier delivers in, else the carrier's home clock. The scan keeps `local_time` and gains
`time_zone` and
`time_zone_basis`, so a consumer can tell a deduced instant from one the carrier stated. A
universal provider's copy that its adapter read on a zone, the provider stating none, names the
zone and basis beside its instant too, with `label` for a provider's UTC label it kept because
nothing placed the scan. A zone
that would date a scan more than a few minutes after the read is not its clock, so the scan
keeps its wall clock alone. A scan dated by its day alone keeps that day. A universal
provider's result lists it above the newest scan of its day at an earlier stage, else below the
day's timed scans, and a consumer
dating it by its neighbours follows that order. A carrier that gives such scans no clock by design,
as BRT does a delivery round or a portal that lists its history under day headings, sets
`tracking.dateOnlyScans`: a consumer need not ask fallback providers for a clock no copy has. A
carrier whose scans usually carry a clock and only sometimes lack one leaves it unset, and leaves
`tracking.localClocks` unset too when its other scans are instants, so a consumer does not hold
its answer back for a dated copy. A carrier whose page states every scan on one clock of its own,
as Landmark Global's does US Central time wherever the scan was, sets `tracking.pageClock`: the
instant stands, but a consumer reads the scan's day on its place's clock. A
zone the carrier states, or one learned for it from copies that carry an instant, belongs in
its adapter. More rows alone do not prove a fresher or more complete history.

The app's scan-identity policies, one per source in `core/catalog/eventIdentity.ts`, say
what identifies a stored scan that its source now reports at the same instant with a
location, without one it no longer reads as a place (a service's name, a status, Posti's
"abroad", Austrian Post's `PLZ` delivery area), with a corrected stage or with new
wording: an unchanged instant, wording and known stage, the provider code, or a comparison
specific to the carrier. Matches must be unique in both directions, and distinct wording
can distinguish scans sharing an instant. A carrier's own policy keeps conflicting locations
separate, and older apps that cannot compare scan evidence only use the policies that need no
comparison. A
policy's `relabelledFrom` names the zone a source once put on every wall clock: a scan
whose wall clock now carries another offset takes over the row stored under the old label,
by provider code and location. A policy's `matchWallClock` serves a source whose feeds put
different offsets on one scan's wall clock: a scan takes over the row showing its wall clock
under another offset, by location and wording. Every carrier's policy that compares scan evidence
has it. A carrier with no policy of its own gets one that matches that way and at the same instant and
known stage: the same wording under another location, or other wording under the same location and
provider code, so a scan a release reads on a better clock, or whose place or words it cleans, takes
over its stored row, which the carrier's answer no longer gives. For a carrier flagged
`tracking.localClocks` it also matches the same wording and location whatever the stage. A scan takes over the row an earlier release stored with HTML or an e-mail address
as its source's policy would match the row without them, and by the same wording and location
without them. A policy's `matchWithinMinute` serves a source whose feeds
date one scan apart, one to the minute and one to the second, in their own wording: a scan
takes over a row less than a minute away that the policy's comparison accepts, as DPD
Germany's app service and guest API do, or Chronopost's service and the La Poste feed
earlier releases read it from. A policy's `redatedScans` names the scans a source re-dates
later, after listing them, and then lists only at their new time, and how much later: USPS's
facility departures, up to a day on. A universal provider's scan has no code to
relabel by: the app leaves it out as a copy of its stored row when its instant moved by whole
quarter hours, up to 14 hours, with the same wording, and that row keeps the old instant
until a re-key.

## Fallback providers

The universal providers answer when no dedicated adapter can, and can complete a dedicated
adapter's partial answer. Commercial ones run only when the caller names them, and UPU is the
default. `universalPlan()` picks and orders the eligible providers: by recorded evidence and
the consumer's own counts first, then HTTP before a browser when someone may be waiting, then
by a draw on the number that spreads the lookups over providers of equal coverage.
[providers/COMPARISON.md](providers/COMPARISON.md) explains the order and
[providers/COVERAGE.md](providers/COVERAGE.md) holds the evidence. A number of seven
characters or fewer reaches them only with its carrier: a provider that guesses the carrier
of a number that short can answer with another shipment at each lookup. Most guess even when
given the carrier, so an answer stands only when it names that carrier or another network of
its brand, or names the partner it hands the parcel to beside the carrier's own leg.

A provider can relay a timeline a carrier wrote to a schedule. Rows a fixed time apart, each
within a second of the one before, four or more, are no scans and are dropped. The step is an
hour or more and not a whole number of hours, which one scan read on several clocks, or a row
written at the same time each day, would be. Rows all on whole minutes stay. A provider left
with nothing has no history, with the reason `written_ahead`.

## HTTP server

The server adds bounded in-memory caching, duplicate-request sharing, provider spacing,
request limits and optional bearer authentication. It has no database.

Requests share a lookup, and its cached answer, when the tracker reads their inputs alike. A
missing field and a blank one are the same, values are trimmed where the tracker trims them,
and a postcode's country counts only beside a postcode. The deprecated `countryHint` is
checked but changes no lookup. Expired entries are swept at most once a minute.

A failed lookup is held too, for at least `failureCacheMs` and longer when the upstream or
the carrier's own after-failure interval asks for it. `Retry-After` says when the server will
ask again. A lookup that needs an input answers 400 with its `field`, and the `carrier` when
known, without `Retry-After`: the request has to change first. A failure on a caller's own
`budgetMs` is never held, nor is an answer whose sources that budget cut short. Only requests
on the same budget share a lookup in progress. A client that leaves stops waiting and is
logged with status 499. The last one to leave cancels the lookup, which frees its slot and is
never held. `maxConcurrent` counts recognitions and tracking lookups together. Limits count
the socket address unless `trustedProxies` says how many proxies append to `X-Forwarded-For`.

Its logs carry route names, status codes and durations only. Library consumers connect their
own observability through `StepRecorder`. The routes are in [openapi.json](server/openapi.json).

FedEx's opt-in residential retry worker uses the same browser flow and bounded second attempt as the primary service. A configured gateway is never treated as evidence of the exit's IP family; page and API proxy tunnels are required. Byte telemetry measures encrypted proxy payload, including page dependencies, rather than billing totals.
