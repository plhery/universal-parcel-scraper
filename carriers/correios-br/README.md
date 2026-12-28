# Correios Brazil

Tracks postal S10 references through the official anonymous single-object portal.

## How it works

Each lookup creates an isolated cookie jar, loads the portal, reads its text CAPTCHA
and submits one result request. A bundled [MIT-licensed model](model/README.md)
recognizes this portal's image locally using a CPU worker reused until idle. One fresh image
retry is allowed after unreadable text or an explicit rejected CAPTCHA. Changed
image formats and exhausted attempts report a challenge for routing fallback.

The portal now puts its query behind Cloudflare Turnstile: the page posts the number with a
form token and the Turnstile answer, refuses the old query with HTTP 405 and a refused token
with HTTP 403. The direct step stops at a page showing Turnstile, and the `trawl` step asks the
browser service. It opens the portal's share link, `index.php?objetos=`, which fills in the
number, waits for Turnstile's token, clicking its checkbox once the widget has a size, and
searches with Enter, which needs no cursor. When Turnstile fails the page says so under the widget;
ten seconds later, without a token, the read ends as a challenge and leaves the caller the time to
ask a provider. The tracker's versioned scripts and styles are kept
between lookups, as a browser cache would keep them.
The service keeps only the reply whose request carried the whole number, the same
JSON the direct query read. The helper names its failures apart: a browser closed under the read
keeps Playwright's words, so the client reads once more when the service has a live browser free;
a failed proxy says so. When the service gives up on a page that never answered, as when it
never loaded, the read fails as transport, not as an HTTP 500 from Correios; a read out of time,
the helper's included, fails as the lookup's budget. After a page showing Turnstile, lookups go straight to the
`trawl` step for a few hours, then the direct step looks again; an unreadable or rejected text
CAPTCHA starts no such rest. When Turnstile refuses the browser service three times in a row, lookups leave the
`trawl` step too for half an hour ([PageRest](../../core/runner/pageRest.ts)). Without a browser service, Turnstile is a challenge and lookups
fall back to the providers. The portal answers a burst of lookups from one address with HTTP
429, a rate limit rather than a missing parcel: it refuses an address's eighth read within about
two minutes, and answers up to sixteen in ten minutes when they are spread out. So one browser
service sends Correios at most six reads in any two and a quarter minutes, and at most nine from one
address in any ten minutes, shared by every tracker in the process; a read past that waits for its turn when the lookup has the time, and
otherwise fails as our own pacing (`rate_limited`, `self_paced`) with the wait. That is 54 reads
an hour, too few for a few dozen parcels each checked every half hour, so the catalog asks for a
refresh at most every hour, every half hour while the parcel is out for delivery, and every parcel
keeps its turn. `CORREIOS_BROWSER_PROXY_URL` names a proxy the browser service opens the tracker's
whole context through, a second address with ten minutes of its own: it takes a read only when its
turn comes before the service's own. The six in a burst count both addresses, as the service can
open the tracker through the second one by itself ([exit routes](../../trawl/README.md)). Set the
variable once a few reads through the proxy return their replies. A host that
keeps adapters' holds (`keepAdapterHolds`) keeps the windows and both rests across
restarts. Fixed `correios.verification` diagnostics
record token receipt or refusal, submission, response counts, HTTP statuses, widget clicks, whether the read
went through the proxy and when the page loaded, the token arrived and the reply came, without the number, token or response body. A response diagnostic is not a claim that its history parsed.

## Mobile app lead

The [official Android app](https://play.google.com/store/apps/details?id=br.com.correios.preatendimento)
uses `https://proxyapp.correios.com.br`: `POST /v4/app-validation/liberacao` with a `requestToken`
for app validation, and `GET /v1/sro-rastro/{object}` for history. Current builds check Google Play
licensing at startup, encrypt the validation token with `libjwt_security.so`, and persist a
`hotp_sequence` in secure storage. Subsequent calls carry a changing `app-correios-check-token`
header derived from the returned token and install state. These are install-local requirements, not
a shared anonymous credential, so the app is not a drop-in replacement for the portal flow. Customer
accounts and recipient phone/PIN remain separate access requirements.

## Notes

The response must echo the requested reference. Scan classification uses both the
event code and subtype; delivery-related codes also describe failures. The types the replies
have not shown yet follow the event list of Correios's tracking webhook
([copy](https://github.com/marcelofecchio/correios-api/blob/HEAD/doc/referencia/correios-eventos-rastreio.json)),
which gives `BDE`, `BDI` and `BDR` the same types. A universal
provider's copy, which carries no Correios code, is read by the wording Correios gives
a recorded code, unless two codes word it alike with different stages. A wording Correios
documents without a code, such as its import guide's payment notice, stages a scan whose code is
not recorded and a copy alike; a recorded code still decides. Scans keep
the provider's newest-first order, including unresolved clocks. Valid explicit
per-row IANA zones provide instants; missing, invalid or ambiguous zones retain
local clocks. The single-object query treats an explicit object-not-found reply as absence when it is
bound to the requested object. Other portal errors, including period errors, stay
inconclusive and carry the portal’s message in lookup diagnostics. The delivery forecast is a calendar day, kept only where the portal
shows it: for an object in transit that it does not mark as late. The service is the
product category the portal names, such as SEDEX. A unit's place is its town and state
followed by `BR`, since a state code alone reads as a country (PR as Puerto Rico, ES as
Spain). A receipt worded to end with its unit, "Objeto recebido em", reads "Objeto recebido"
when the reply gives the unit no address. The unit an item waits at or was collected from is its
pickup point, by the name, address and postcode the portal shows under that scan; one without a
name goes by its kind ("Agência dos Correios"). The recipient's
name is read, and the first name the portal shows as "Recebido por" is who signed. The limit the
waiting scan gives for the collection is the pickup deadline. Proof images, locker codes, the
recipient's documents and tokens are excluded, and the browser service's helper leaves them out of
its reply. A scan that withdraws the one before it ("Favor desconsiderar a informação anterior")
puts the item back at the stage it had before the withdrawn scan.

Mail from abroad keeps the S10 number of the post that sent it. The portal lists that post's
posting, office of exchange and dispatch (a transfer without a Brazilian unit, before the
item's first scan in Brazil), then the item from its arrival in Brazil, with each row's
zone. Customs' review of the declaration names a Brazilian unit and can come before the
item arrives, so it does not count as the first scan in Brazil. The sending post's rows carry its wall clock but Brasília's zone, as China Post's own
scans of the same items show, so they are read on the clock of the country the number ends
with, its main clock where it keeps several (basis `carrier`): a wall clock left alone would
be dated on Brasília's zone after the parser. It reaches Correios Brazil
when a caller names it, a provider names it (some write "Brazil Post" or "Correios do Brasil", Ship24 "Correios (Brazil Post)"), or a result gives
Brazil as the destination of an S10 item. The arrival in Brazil reads as transit, and so
does a posting the sending post lists again when it dispatches the item. An import Correios
numbers itself (`NN…BR`) lists the declaration sent to customs first and its posting when the
shipper hands the item to the airline abroad: a posting listed after the item has moved on
reads as transit too. Before the item reaches Brazil, that declaration ("Informações enviadas
para análise da autoridade aduaneira") is data sent ahead of it, not a customs hold: it reads
as registered, or as transit after a posting. Once the item is in Brazil it reads as customs.

## Testing

Set `CORREIOS_BR_TRACKING_NUMBER` to an authorized real reference and `FLARESOLVERR_URL` to a
browser service built from [trawl](../../trawl/README.md), then run
`npm run test:carriers:live -- carriers/correios-br`.
