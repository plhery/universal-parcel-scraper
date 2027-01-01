# Optional TRAWL browser service

Some carriers and universal providers only answer a full browser session. This image extends
[TRAWL](https://github.com/germondai/trawl) with identity-bound capture for DHL Express, FedEx, UPS, USPS, Royal Mail,
Australia Post, YunExpress, 17TRACK, SF Express, WanbExpress, XPO, Asendia, Correios Brazil, DHL Poland, Magyar Posta, Poste Italiane, SwiftX, China Post, JD Logistics, Ozon, MailAmericas, LBC Express, Evri UK, Interparcel, DPD UK, J&T Express Brazil, J&T Express Malaysia, Onlog Express, Viettel Post, ZTO, HuaHan, Correos de Costa Rica, DAO, PasarEX, Peddler, Rohlig SUUS Logistics, Onex, Neighbour Express, Magic Trans, APM Logistics, Depo, Gintracom, Easyship, Transglobal Express, Turkon Line, Turkish Cargo, Hapag-Lloyd, Maersk, Biman, Kuwait Post, CDEK, SkyPostal, BEST Express Malaysia, Ghana Post, OCASA, Saia, Air France KLM Cargo and Etihad Cargo. The adapter checks the captured response against
the requested parcel. A solved challenge alone is not tracking history.

MailAmericas lets the official page complete its AWS check in a fresh context, then captures
only tracking POSTs for the requested number. It retains bounded refusals and retries without
cookies, challenge tokens or rendered pages.

Onlog Express uses the canonical guest form and its own Turnstile callback. When the CDN
loads before the page defines that callback, the helper invokes the existing initializer
once if its widget is still blank. It captures only the whole-reference guest request and
projects its reference heading and scan rows, preserving minute wall clocks.

DAO opens its English guest page in a fresh context. It waits for the native interactive
Turnstile frame before bounded checkbox clicks, then captures the exact whole-reference GET.
The page owns its nonce, timing header and single-use token; only selected tracking fields leave
the context. An unfinished widget remains a challenge.

SkyPostal opens its tracker with the number in the address and presses Search once the page's
Turnstile widget holds a token. Three clicks on its checkbox without a token end the lookup as a challenge. The page seals its lookup and the reply with a passphrase its script
gives every visitor; the helper opens the request to keep only the single lookup of the whole number,
and opens the reply to pass on the scans' fields the adapter reads, without the token, the visitor's
details or the proof of delivery. A refusal keeps its status and no page. When the scans carry only
SkyPostal's own label, the page resets its widget, the helper clicks the new checkbox, at most three
times, and searches the number alone in the page's Multiple view; the summary that names the shipment's
external number goes with the reply, cut to each row's waybill and numbers, or with the status that
kept it away.

BEST Express Malaysia opens its tracker with the waybill in the address; the page looks it up at once,
the gateway answers `risk_001` and names Cloudflare, and the page repeats the lookup with its Turnstile
token. The helper clicks the widget's checkbox when it asks, at most three times, lets through only the
page's lookups whose body is the whole waybill alone, at most three, and passes on each reply's refusal
code and scans without couriers' records or coordinates. A refusal keeps its status and no page.

Saia opens its tracker's details page for one eleven-digit PRO. The page earns its Turnstile pass,
trades it for a temporary token and asks for the PRO's details with the PRO sealed under the key its
script gives every visitor. The helper clicks the widget's checkbox when it waits, at most three times,
opens each details request's sealed PRO and lets through only the page's requests for the whole PRO,
at most two. It passes on the PRO the reply names, its status, weight, estimate, the delivery's day and
hours, signature, shipper's name, consignee and history rows, or the service's error for an unknown PRO,
without the shipper's address, references, driver or terminals. A refusal keeps its status and no page.

InPost UK opens its result page for one number in Yodel's layouts. The page runs its own Turnstile
and posts the number with the token to `/tracking/api`; the helper clicks the widget's checkbox only
when Turnstile asks, at most three times, and captures that one post for the whole number: 200 for a
parcel, 404 with `not_found` for a number the tracker does not know. It passes on the parcel's statuses,
destination type and country, delivery window and scans with their code, words, time and town, and the
key names of the parcel and its first scan, without names, addresses, postcodes or the token.

Peddler fills its tracker's form from the address, lets the page's own Turnstile give the form its
token and submits it, at most twice when a token is refused. The tracker sets a cookie for that one
number, and the page then asks for its data; the helper captures that request alone and passes on
the events without courier names, their positions or the delivery address.

Rohlig SUUS Logistics opens the guest order page for the number, which gets its own invisible
reCAPTCHA Enterprise token and asks for the order. The helper captures that lookup alone, an empty
204 for a number the tracker does not know and an empty 500 for a missing token, and passes on the
events and countries without addresses, names, references or documents. When reCAPTCHA scores the
token too low, the tracker answers 400 and the helper reloads the page once for a new token.

APM Logistics opens its tracker page for the waybill, `cek-resi?resi=<waybill>`. The page gets
its own reCAPTCHA v3 token and posts it with the waybill. The helper captures that post alone
and passes on the checkpoints, their towns and branches, the hubs and cities of origin and
destination and the delivery status, without names, addresses, phones, rates, staff or
couriers. A token reCAPTCHA refuses gets `Google Captcha Error`, and the helper reloads the page
once for a new token.

Depo opens its tracker page for the number, `sledovanie-zasielky/?number=<number>`. The page gets
its own reCAPTCHA v3 token and posts it with the number to WordPress's `admin-ajax.php`. The
helper captures that post alone, as the reply does not name the number, and passes on each
state's name, time and place, or the number and message of an error, without the sender or the
cash on delivery. reCAPTCHA scores the token the page asks for as it loads too low, and the
tracker answers `recaptcha-failed`. Four seconds later the helper submits the page's prefilled
form once, which asks for a new token.

Onex opens its English tracker for the number once Cloudflare lets the page load, and the page
submits the number from its address. The helper captures that lookup alone and passes on the
events and the import and export dates without weights, boxes, prices, taxes or another carrier's
scans.

Transglobal Express opens its tracking form once Cloudflare lets it load, types the whole
reference and lets that one post through. The form redirects a reference it knows to the result
page of that order; the helper checks that the redirect names the reference's order number and
follows it. It passes on the legs and dated rows alone, or the form's `Order not found`. The
redirect's address carries the order's delivery postcode, which no row or log keeps.

Magic Trans opens its tracker for the number, drags the thumb of Yandex's SmartCaptcha slider
across its track and, once the check issues its token, clicks the page's button, which posts the
number with the token back to the same address. The helper aborts other lookups and the page's
maps and analytics, captures that lookup alone, and passes on the status, the dated rows, the
transport and delivery kinds and the terminals' cities from the answered page, without weights,
cargo names, payment, addresses or phones.

Pos Indonesia opens its English tracking page for the number and declines the cookie banner. The
page runs its own Turnstile and, once the token is set, posts the number with it to the page's
server action at the same address; the helper clicks the widget's checkbox only when Turnstile asks,
at most three times, and leaves TRAWL's solver out, since a token it injects gets a null answer. It
captures that one post for the whole number and passes on the receipt number, product, shipment
date, the recipient's name and address as the site masks them, and scans with their time and words,
and the key names of the reply, without the sender's name and address or detail links. A null answer
is a number the site does not find; `CAPTCHA_INVALID` remains a challenge.

Gintracom opens its Ecuador tracker for the guide once Cloudflare lets the page load. The page
reads the guide from its address, gets an invisible reCAPTCHA token and posts both. The helper
captures that lookup alone and passes on the status, the stage and the dated rows, without the
shop, the contents, the amount to collect, the return risk or the delivery-day choice. A token
reCAPTCHA refuses gets 422, and the helper reloads the page once for a new token; when the check
shows its pictures instead, the helper stops and says so.

Easyship opens its trackmyshipment.co page for the shipment id once Cloudflare lets it load. The
page gets a reCAPTCHA v3 token and sends it in a header with its lookup of the id on Easyship's API,
which answers in brotli the generic capture does not read. Only that lookup and its preflight reach
the API, at most twice: the helper keeps the decoded reply and passes on the courier, its number, the
status, the dates and the scans, without the seller, insurance and duty offers, the destination town,
postcodes or coordinates. An unknown id keeps its answer; a refused token gets a request to reload,
and the helper reloads the page once for a new one.
Turkon Line opens its tracking page once Cloudflare's check reloads it, types the number into
the page's search box and presses Enter. The page then asks for the booking's milestones and for
each container's moves, as a guest. The helper lets only those two lookups for the whole number
out, captures the containers' moves, and passes on the events and ports without weights,
dangerous goods, reefer settings, vessels or voyages.
Turkish Cargo's tracking page reads the waybill from its address and posts its search. The helper
keeps that search's reply only when its body names the whole waybill, and keeps a PerimeterX refusal
by its status alone, without its tokens; the page does not search again after one. Through a
request's proxy the helper opens its whole context there.
Air France KLM Cargo and Etihad Cargo open their tracker's empty search page and have its script ask
for the one waybill, both through [akamai-visit.mjs](akamai-visit.mjs). Akamai resets that request
until it has accepted the visit, which takes the pointer moving on the page, and refuses an address
for minutes after a few resets. The helper asks once per accepted visit, and keeps Akamai's cookies
of the last one that got an answer in memory for the next. It passes on the waybill's record and
Etihad's error replies, and only the status of any other answer.
Speedy opens MySpeedy's English tracker for the number. The page passes its Turnstile check and
asks the tracking endpoint for the number with its token. The helper keeps that one reply, the
missing-resource page of a number Speedy does not know, or the 406 of a refused token.
DPD Romania opens MyDPD, the same tracker on DPD Romania's host, for the waybill and keeps its
one reply the same way. DPD Greece does the same on its own MyDPD host.
OCASA opens its tracker with the number in the address. The page posts it once with the token of an
invisible reCAPTCHA, and the helper keeps that reply, or the 400 of a refused token.
CDEK opens the Russian tracker on `www.cdek.ru` for an order numbered `AK-` and nine digits. The
page passes ServicePipe's check and asks the site's tracking endpoint for the order once. The helper
keeps that one reply, or the 404 the site gives an order it does not know, and leaves pictures,
fonts and measurement unloaded.
Hapag-Lloyd opens its tracking page with the whole reference in the page's route. Cloudflare's
check and then the page's own Turnstile may each show their checkbox. The page lays a cookie dialog
and a welcome tour over its own; the helper hides both, and clicks a checkbox at most four times, when
it stands still and nothing covers it. The page then asks the tracking service for the reference's
moves with its Turnstile token. It waits eight seconds for that token, so the helper sends the page's
form again when the token came later. Only the request for the whole reference goes out, at most
twice, and the helper passes on the containers' moves, places and means of transport, or the error key
of a refusal, without container types, weights or voyages.

Maersk opens its tracking page for the whole bill, booking or container. Akamai lets the
service's browser through, with the sensor data the page's script sends, and the page then asks
Maersk's tracking API for the number. That reply comes gzipped, which the generic capture does not
read. Only that request for the whole number goes out, at most twice, and the helper passes on
the decoded shipment kind and number, the country it is bound for, the containers and their moves
at each place, or the not-found answer, without vessels, voyages, parties or cargo.

Neighbour Express opens the return-label guest page in a fresh context and lets its native
reCAPTCHA v3 callback submit the whole reference. The helper captures that single POST and
reads the browser's decoded response, preserving its native verification refusal or selected
identity, milestones and stated offsets. Contacts, notes, verification tokens, cookies and page
HTML remain in the context. It does not solve the separate AJ image challenge.

Viettel Post opens its public guest form, completes its native reCAPTCHA and lets the page
sign the request with its fresh browser key. The capture binds the whole waybill and retains
verification refusals before an automatic retry. A configured proxy carries the entire fresh
context. Only selected identity and scan fields, the expected day and the names of the sender,
recipient and courier leave it; keys, tokens, phones, addresses and rendered pages stay out of
the result. Audio cooldowns remain shared, with a checkbox-only attempt
while audio is unavailable.

Pro Carrier, Delnext, MRL Global, AIT Worldwide, Hitch, PBT, Celeritas, Hi-Trans Express
and Aquantuo also use the ordinary browser tiers after a challenged HTTP lookup.
Their adapters read the rendered page through the same identity checks as HTTP; no carrier
helper or image rebuild is needed.
Trendyol Express uses those tiers for its public shipment page and reads the complete
collapsed timeline without recipient details or delivery controls. HIT Cargo uses them for its
tracker's JSON reply, and reads an unknown guía's HTTP 404 reply with its body.

Ozon's helper waits for its guest form after browser verification, then reads the matching
posting API through a bounded decoded stream. It returns the full timeline without retaining
cookies or the rendered page. Ozon Rocket references are outside that helper's scope.

USPS also captures its tracking request's redirect to the official outage page.
That redirect can leave the verification wrapper blank; retaining it lets the
adapter distinguish temporary unavailability from an unresolved challenge.
A cookie session USPS sent there is dropped instead of replayed, and a fresh browser sent
there saves none ([usps-tracking.mjs](usps-tracking.mjs)). USPS sends the first read of every
browser session there, so tracking reads go through TRAWL's named sessions that USPS has already
let through, prepared through the read's proxy when it names one (see Sessions).

Spee-Dee also uses the service's HTTP tier after a refused direct connection; the benefit
is the service's network, and no browser is launched. MTCaptcha (Hongkong Post)
needs handling that this image's solvers do not provide; its
[documentation](../carriers/hongkong-post/README.md) describes the verification flow.

Track123 runs Tencent's invisible check on a blank document served at the address of the courier page the request names, in a fresh context, then sends the page's query for that courier and the whole number, with the check's ticket, and its polls from that document. The courier page itself takes longer to load than the lookup. Only history fields leave the context and the ticket is used once. The service keeps Tencent's script and style files between lookups, for as long as their cache headers allow and a day at most, as a browser that came before would: reading them takes longer than the rest of the lookup, and the network that serves them drops connections from the server in bursts. A check that asks for a visitor's answer ends the lookup as a challenge.

LBC Express binds the public page's main-frame tracking POST to the whole label and
decodes its compressed response. Its bounded capture retains automatic verification
retries and returns selected identity and scan fields with the consignee's name and the
scans' own words, without addresses, remarks, nonces, cookies or a page archive.

Evri UK binds the whole-barcode customer search, its parcel identifier and the
lookup-day history URN in a fresh guest context. It reads decoded tracking
responses even when their content length is absent, preserving bounded retries
and final refusals. Only selected history leaves the context, without page
HTML, cookies, rotating keys or ownership details.

Interparcel shows a parcel's scans only to a request that names the tracking page as its
referrer, and a browser opening the address sends none. Its helper opens the reference's page in
a fresh context and waits past any Cloudflare check for the track form or the scans, then has the
page request its own address once, as Ozon's helper reads its API: a byte-bounded stream with its
own deadline, sending the page as its referrer. Only that reply's status, type, `Retry-After` and
HTML leave the context. A page that answered without that reply returns no capture, which the
adapter reads as a challenge, and one that never answered returns an error.

DPD UK opens its public tracker for the whole number in a fresh context. The page searches
the reference, then runs an invisible reCAPTCHA before it opens the parcel, and uses the
token only to log in with a postcode. The helper opens the page's parcel route for the code
the search issued instead, which reads the detail and events without a token. It keeps those
reads alone, decoded, and stops at the first refusal or 404. Responses for codes the search
did not issue for the number are dropped. Only the JSON, its status, content type and
`Retry-After` leave the context.

SiCepat's helper reproduces its official app's inline guest WebView, at the app's configured
origin, rather than fetching the challenged homepage. It returns one fresh reCAPTCHA v3
callback in a tagged client envelope, without a tracking number or cookies. The SDK uses
it once through its own supplied HTTP transport for the whole-waybill app lookup. This
bootstrap output is separate from a captured tracking reply.

Camoufox 159 removed `humanize`: the pointer jumps straight to each position a helper moves it
to, so a slider drag that should look human moves in steps of its own. The browser's `fill` reaches
a field as a paste, which some forms drop; China Post's helper types its number instead.

The helpers that tick Google's reCAPTCHA checkbox (DHL Poland, Correos de Costa Rica, PasarEX, Freight
Aero, Kuwait Post, Ghana Post and Poste Italiane) run in a second browser: TRAWL's Camoufox build launched
through camoufox-js 0.13, TRAWL 1's launcher. From a residential address the checkbox passes that identity
and turns away the one the official launcher generates. The pool keeps the official launcher, under
which Australia Post and SF Express read more often. The second browser is shared by those lookups,
closes after fifteen idle minutes or forty runs, and a lookup it cannot start in time runs in the pool
([legacy-camoufox.mjs](legacy-camoufox.mjs)).

ZTO's helper runs in another browser of its own, which shows Windows or macOS
([desktop-camoufox.mjs](desktop-camoufox.mjs)). The pool's browsers show Linux, and for hours at a time
Dingxiang refuses every right answer such a browser gives, while it takes those of a Windows or macOS one
on the same server and address. It closes after five idle minutes or ten lookups, and a lookup it cannot
start in time runs in the pool.

An app that drops a lookup and asks again seconds later, as one does when its reader saves a parcel whose
number it is still recognising, would have the carrier asked twice at once: the browser goes on with the
first. ZTO's second ask waits for the running one's answer ([shared-lookup.mjs](shared-lookup.mjs)), and
runs on its own when that one ended without an answer from ZTO. The `lookup.shared` warning counts them.

TRAWL 2.1 answers checks that earlier releases left alone, and this image leaves them alone too
([checks-left-alone.mjs](checks-left-alone.mjs)). CaptchaFox, Tencent's captcha and Baxia's picture
puzzle are not solved; Baxia's slider is. Kasada's page is reported as blocked at once, without a
wait for its script. A browser does not submit Anubis's proof itself: it waits for the page's own
script, and the HTTP tier keeps its proof. A page with CaptchaFox, Tencent's
captcha or FunCaptcha is returned as it is.

## Fresh contexts

Helpers that read one lookup in one fresh context share its lifecycle through
[helper-context.mjs](helper-context.mjs): it opens the context, through the request's proxy
when one is given, creates the page, installs the outbound policy, runs the carrier's steps
against the deadline and the request's signal, and closes the context within a cleanup
window, asking for a new browser when the close does not finish or the context never opened.
A context that arrives late is closed on arrival. The carrier keeps its own capture, observes before navigating, and
builds its reply on failure before cleanup, so a challenge seen at the deadline is kept. A new
helper of that shape should use it. Helpers that keep a session or page, reopen contexts or
pages within a lookup, or prepare the context before its page keep their own lifecycle.

## Sessions

The service reuses browser sessions, never parcel responses. FedEx keeps one verified context
per pooled browser and discards it on expiry (`FEDEX_SESSION_IDLE_MS`, two hours idle, or
`FEDEX_SESSION_MAX_AGE_MS`, eight hours old), mismatch or failure. The edge refuses new
sessions far more often than kept ones, and a kept one it refuses costs no more than a new one. A context is verified when the
edge accepted its last lookup and FedEx answered for that number, with tracking or with its
answer that it has none; each lookup still submits and captures its own request. A refusal,
an unreadable reply or another number's reply ends it. A new session waits up to four seconds
for FedEx's cookie banner; a kept one clicks it only when it already shows. TRAWL's named
sessions do not replace it: FedEx's API refuses the tracking call a kept session page makes for
a tracking URL, and the untrusted input of a session eval never sends one.

TRAWL replaces a browser after `BROWSER_RECYCLE_AFTER_CONTEXTS` new contexts, which ends
its FedEx session; a new session is usually refused. A browser with a verified FedEx session
is held past that count while the session works, at most once. The hold ends, and the
browser is replaced as usual, when the session ends, after `FEDEX_HOLD_MAX_LOOKUPS` (120)
more lookups (FedEx's and other carriers' new contexts) or `FEDEX_HOLD_MAX_AGE_MS` (an
hour) after the pool first asked to replace it. No browser is held while the container's
working set is above `FEDEX_HOLD_MAX_MEMORY_SHARE` (70%) of its memory limit, or while the
limit is unreadable. That is the cgroup reading TRAWL's pool already takes; Firefox has no
cheap per-browser figure. Recovery replacements and other browsers keep TRAWL's policy. Its
memory pressure check, which replaces a browser that ends a lookup while the working set is
above 85% of the limit, leaves the last browser with a verified session alone, and any while
another is being replaced, up to `FEDEX_SPARE_MAX_MEMORY_SHARE` (95%). The constants are in
[fedex-session.mjs](fedex-session.mjs).
A `fedex.browser-hold` warning records each hold that starts, ends or is declined, with
its reason, browser slot, lookups, age and memory share, and each browser spared this way.

USPS reads go through named TRAWL sessions, `usps-tracking-<n>`, which keep their context and
their browser. USPS refuses each session's first read and lets only some sessions through,
whatever the browser or address; one it lets through keeps loading tracking for a while. So
sessions are prepared in the background, away from any lookup: a new one reads the last requested
tracking page up to three times, ten seconds apart, and is kept once tracking loads. Two are kept.
A lookup reads through one of them, and once more through the other when the first turns it away.
A session is replaced after two refusals in a row, after two hours, or when its browser goes.
After four new sessions in a row that USPS let none through, none is opened for two minutes, a
rest that doubles up to sixteen minutes until one is let through, and none is opened once no
lookup has come for half an hour. A lookup waits up to twenty seconds for a session
being prepared; with none ready it fails with HTTP 503 without reading, since a fresh context's
read is always refused. A `usps.session` warning records each session created, let through and ended, with its
reason, reads and age, and each rest. It also records each trial read with what it met (tracking,
USPS's outage page, another page, an error or the read's timeout), a session that could not be
opened with its status, and those counts on a session USPS did not let through, so refusals can be
told apart by cause.

USPS refuses one address's sessions for hours while it lets another's through, so a read that names
a proxy has sessions of its own, `usps-tracking-proxy<n>-<n>`, prepared through that proxy, kept and
rested apart from those on TRAWL's own address. Up to two proxies get sessions; a read through any
other uses the pool. Their `usps.session` warnings carry `route: "proxy"`, never the proxy's address.
A proxy is paid by the byte, so its exit keeps one session, rests after two USPS refused, and
prepares none once no lookup came for five minutes. An exit that read five lookups within ten minutes
keeps a second, as TRAWL's own address does, so a lookup one session turns away is read again through
the other.

Each USPS session runs in a browser of its own: the pool's Camoufox binary launched through
`playwright-core` without the Camoufox launcher's generated fingerprint, which USPS's bot check refuses. The
browser closes a minute after its session has no context left.

With `USPS_WARMUP_NUMBER` set to a public USPS sample and `USPS_WARMUP_PEER` to the network alias
clients use, a new container prepares these sessions before it opens its port while another
container under that alias answers its health check: it reads that number's tracking page as a
lookup would, and listens once both sessions are kept, after five minutes when USPS refuses new
ones, or as soon as the other container stops answering. Meanwhile the container it replaces keeps
serving, since a client that finds the new port closed connects to the other address under the same
alias, and a rolling deploy stops the old container only once the new one answers its health check.
A container started alone, after a reboot or a crash, opens its port at once and prepares the
sessions in the background. Give the health check room for the wait (start period plus retries
times interval above five minutes). A `usps.warmup` warning records whether the port was held and
how the wait ended, with its duration.

Australia Post, DHL Express, SF Express, WanbExpress, XPO, Asendia, Correios Brazil, DHL Poland, Magyar Posta and ZTO use fresh contexts.
Australia Post also uses its capture helper through a request's proxy, keeping that route's
browser settings. Its exact guest query starts without the generic page's challenge waits;
custom session state or explicit page-readiness options keep the ordinary browser path.
Its guest request runs in the page's execution world, preserving DataDome's native fetch wrapper;
the worker's isolated evaluation world has a different fetch. Intermediate API refusals stay in
the response sequence while that wrapper verifies and retries within the same deadline.
DataDome's first slider is dragged once, from elsewhere on the page onto the handle and across
to its target, along a path of the helper's own in small steps: curved on the way to the handle,
then fast at first and slowing onto the target. A pass lets the tag repeat the held request; a second slider, a failed drag, its picture
variant or less than 7 s left ends the read with the refusal captured. Its block waits for another
address, so it ends the read at once; a device check keeps the wait, and a refusal of unknown kind
ends it after 5 s. A failed read's reason names the API statuses, whether DataDome's first report
was answered, whether the key was known, the refusal's kind and what the drag came to. An
`australia-post.refusal` warning records each refused read: the kind, the drag, how the read ended
and how long the request was held.
DataDome refuses a new visitor's first tracking request and checks the browser for some 5 s, so the
service keeps its `datadome` cookie from an answered read and sends it with the next ones for 30
minutes. It keeps one per user agent: DataDome takes the cookie from another browser with the same
user agent and through another exit, and the pool replaces its browsers too often, and spreads the
reads over too many exits, for a cookie tied to either. A read with it that ends without an answer
drops it. The cookie stays in this process's memory, out of replies, logs and Redis. An
`australia-post.kept` warning records each read it carried past the check, and both warnings say
whether a kept cookie was sent (`kept`) and whether it came from the same browser (`sameBrowser`)
and exit (`sameExit`).
Through a proxy its page loads only the document, DataDome's requests, the tracking request and
an app module whose key the process has not read; everything else is refused to save proxy bytes.
A request's proxy carries WanbExpress's whole fresh context; through it the helper runs only
the page's passive check and leaves a visible checkbox unsolved.
Veho's helper opens the tracker's home page, with no tracking number, in a fresh context and
returns only the guest attestation the page obtains: the token and its lifetime, or the
refusal's status. A request's proxy carries that whole context.
SF Express solves GeeTest's slider locally and asks for at most two other puzzles when it
cannot read one. It reads a puzzle's pictures while the puzzle slides in, and drags once it has come to
rest: a puzzle shows for a moment at its place before it slides, so one still look proves nothing. The
page's visit counters, Facebook box and trade-register seals are not loaded.
ZTO solves Dingxiang's slider and ordered-character challenge locally, with at most two
concurrent offline OCR workers; a request waits for a free worker within its deadline. A
worker reads a picture's characters in parallel, with the scores a serial read gives. Each
worker ends with its request and retains no images. A puzzle the helper cannot read is
swapped for another through Dingxiang's refresh control, at most twice per lookup.
Dingxiang shows a refused puzzle again unchanged, so the same control asks once for
another picture after each refusal; the warning counts these refreshes.
The page asks four hosts one after another before its first puzzle shows, so the helper opens
those connections while the page loads.
When Dingxiang refuses a lookup's first two slider answers, it takes no later one from that browser either:
the helper gives the lookup up there and asks for the browser's replacement, so the next lookup gets
another fingerprint. A pool browser holding a
verified FedEx session is kept, because its replacement would end the session; the warning's `browser`
field says whether the browser was replaced or kept.
The `zto.verification` warning records how each run ended. For each puzzle it gives the
kind, the slider's match score or the OCR's confidence, boxes and time, and whether
Dingxiang accepted, refused or escalated the answer to secondary verification.
Puzzle readiness, analysis, input and verification have separate timings. Each verdict
stays bound to its submitting request, and an unfinished later challenge keeps its timeout.
Fading puzzles wait until visible, and coordinates are discarded if the puzzle changes
during analysis. The warning has no images, answers, tokens or tracking numbers, and
the adapter reports the same outcome as its challenge reason.
Verification failures and the public tracker's incomplete history still need enabled providers.
SwiftX emits a `swiftx.verification` warning for an observed image challenge or
an unresolved prepared page, using fixed puzzle types, outcome labels and counts.
Analysis labels distinguish worker limits from an uncertain image match.
It retains no images, answers, tracking identifiers or verification tokens.
China Post reads its ordered-character prompt offline and takes click positions from the
shared character worker; a worker failure stays unreadable. Its puzzles draw solid characters
turned at most a quarter turn, so it asks the worker for a quick read first: one reader over
those turns of each plain crop. An order that does not clearly lead the next one gets the
worker's full read. It submits the anonymous preview form
and can refresh a completed but unreadable prompt once through the official widget,
within the same two-puzzle limit and deadline. Worker errors, cancellation and timeouts
do not trigger that refresh. The replacement must have a new identifier and background,
and its image must be displayed before solving it. A `china-post.prompt-refresh` warning
records the recovery's bound scan count without puzzle content. The helper
retains only scan state labels and local clocks. An entry form that fails to load
ends the lookup; reloading the page rarely brought it back. An identified
unsolved verification on an HTTP 200 page reaches the adapter as a challenge,
with its phase retained in a `china-post.verification` warning. A `china-post.timing`
warning gives each lookup's final phase, puzzle count, OCR time and the times its page,
form, first puzzle and tracking reply arrived. Its two-scan guest window stays marked
incomplete; the helper enters no phone digits and signs into no account.
HuaHan's helper opens no browser: it makes the guest form's own requests and reads the
ordered-character picture with the same worker, whose only read is one reader over the few turns
its solid characters take. HuaHan draws them on one of six pictures, kept without characters in
`huahan-scenery.json`: the worker subtracts the one the puzzle was drawn on, which leaves the
characters alone on white, and reads a puzzle on any other picture as it is. Clicks are sent at the
size the widget shows the picture, not at the picture's own. A request's proxy carries the same requests on one
connection; a browser context's request client opens one for each. A reading below its confidence floor is
not submitted; each of at most three pictures opens its own verification session, which
HuaHan counts per address, and a later one opens only while 8 s are left. The widget's refusal returns in the reply's shape, and a
`huahan.verification` warning gives counts and an outcome label, without images or tokens.
JD's domestic single-icon helper matches the prompt's foreground colour pattern,
then independently segments each candidate region to check its shape in the same
rotated pose. Empty rotation padding does not exclude icons near an image edge.
Competing colour matches remain ambiguous even when scene segmentation loses part
of a second icon. Both shape and colour need a margin over other locations.
It declines ambiguous images and layouts outside its supported geometry, and its
`jd.verification` line names which (`geometry`, `image`, `foreground`, `matching` or
`ambiguous`). Its worker has a deadline and concurrency limit; click geometry binds both
displayed images. Readiness and clicks identify the unique image pair inside JD’s
verification modal, so changing inner widget classes does not break the helper.
Its official page retains the original guest session and submits tracking only after
accepted verification. After a visual abstention, the helper may refresh up to three times in the same
session while the remaining lookup budget permits it: the matcher declines puzzles, not waybills, so a
fresh puzzle is a fresh chance. It waits a second after a puzzle appears before refreshing it, since
JD's widget ignores a refresh clicked sooner. Both new images must load and settle before analysis;
worker failures and submitted refusals are not retried. Diagnostics retain only the bounded
attempt reasons and refresh count. Both the request and response bind the whole
waybill. A planned click alone is not accepted verification.
When JD's page then asks for the last four digits of a phone and the address ends in
`#trawl-phone-digits=` and four digits, the helper types them once into the page's dialog and lets out
only the search that carries them. The page posts that search to `api.jdl.com` or, as before, to `www.jdl.com`; the capture
names the second for both, since adapters ask for that one. The page never sees the fragment, and neither the capture nor the log keeps the digits.
DHL Poland uses TRAWL's native checkbox and audio solver, on a page opened in the language the
request names (`lang=en-gb` or `pl-pl`), which words its scans. While the shared audio pause is
on, it makes a checkbox-only attempt.
Poste Italiane uses that solver only after its tracking API requests a CAPTCHA. Its page
submits the issued token and the helper captures the matching history, keeping the earlier
refusal and excluding verification tokens and recipient fields. A disappearing widget does
not override a tracking request already in flight: its response and body finish within the
same deadline. Failed or unfinished later requests stay failures. While the audio pause below
is on, the helper does not open the page: the adapter asks it only after a direct search drew
the CAPTCHA from the same address, so the page would show it again. The fixed-label
`poste.verification` log records native solver outcomes and pending-request counts without
tokens, parcel identifiers or page text.
Its scoped native modules replace upstream raw debug logs with fixed events.
It submits its history form after reCAPTCHA verification and returns only
the waybill and scan fields, excluding recipient acknowledgements and verification tokens.
Asendia waits for its own Turnstile callback to enable search and binds the captured POST
to one whole identifier. Given a delivery postcode in the fragment, it opens the scans through the page's dialog; otherwise recipient verification leaves the current status only.
Correios Brazil opens its tracker's share link, waits for the page's Turnstile token and searches through
the form, keeping the reply whose POST carried the whole S10 number without locker codes, receipts or
recipient fields. A request's proxy carries its whole fresh context. Its `correios.verification` warning
counts token receipt, submission and bound responses with HTTP statuses and says whether the read went
through the proxy, without identifiers, tokens or page content. XPO scopes the checkbox
solver to its visible widget while the public client completes verification and tracking.
Magyar Posta renders the Posta app's invisible reCAPTCHA Enterprise widget on the app's WebView
origin, answers its audio challenge with TRAWL's speech-to-text and posts one number to the app's
guest list, keeping the reply without names, phone numbers or the token. Its fallback opens the
tracker the public page frames, solves the checkbox there, searches one number and keeps the
result page its search redirects to, without scripts or form tokens.
DHL Express waits for the public
page to complete verification and repeat tracking after an intermediate HTTP 428. The check, a proof of
work of some 4 s, gives a cookie good for three tracking requests, so the browser's next two lookups
send it; one DHL refuses is dropped and the visit starts over.
17TRACK submits a supplied postcode through the site's form and binds the capture to
the number and postcode in its outgoing request.
TRAWL waits for a page's load event and a quiet network before it asks a capture anything. 17TRACK's
capture ends those waits once the page asks for the number, and Postal Ninja's once its widget shows
the form: both pages keep loading long after their tracker works. Their pages also drop pictures,
fonts, media and the advertising and measurement hosts they load, which no lookup reads; navigations
and Cloudflare's checks always pass, and a Cloudflare wall keeps TRAWL's waits.
UPS binds the browser POST to one tracking ID and retains the latest bounded
response sequence, including refusals after the body extraction budget is spent.
SwiftX's page clears Cloudflare's managed challenge and offers a slider when Turnstile
cannot complete. Its scoped helper matches cutouts, image seams, circular rotations and
ordered icons offline, rejecting ambiguous matches. It uses the page's pointer handlers,
with at most two puzzles; verification tokens stay in that context. It skips the optional
recipient phone dialog, which can come before any puzzle, through the page's Skip control.
The page then posts one GraphQL query; the helper keeps
the decoded reply only for the query naming the whole number in the page's address.
When the address ends in `#trawl-phone-digits=` and four digits, an init script removes that
fragment before the page's scripts run. Once a summary without scans arrives for the number,
the helper types the digits into the summary's own field once and presses its View full
tracking button. It keeps the query that carries those digits as `phoneLast4`, marked
`phoneDigitsSubmitted`, and refuses one with any other digits.

Redis is optional. It stores cookies, user agents and the audio pause deadline with a TTL, not tracking history, and a
cached session that fails falls back to a fresh browser. Do not expose Redis.
A cached session replays in its own fresh context rather than the pool's shared one, and every
tier returns and caches only the cookies of the requested or final page's site, so one carrier's
call never carries another site's cookies. Without a proxy, that context does not count toward
`BROWSER_RECYCLE_AFTER_CONTEXTS`, which is meant for challenge solves: counted, the busiest
carriers' replays replaced each browser every few minutes. The [patch](site-cookies.mjs) stops the
build when TRAWL's code it changes moves.
Keeping a browser session does not make an application CAPTCHA token reusable;
the site can require fresh verification for each action.

## Run it

```sh
docker build -t universal-parcel-scraper-trawl trawl
```

A host that keeps a Dockerfile without its build context, such as Coolify, takes the output of
`node trawl/render-coolify.mjs` instead. It embeds sources while they fit Coolify’s argument
budget; larger builds fetch unchanged files from a pinned public commit and verify their
SHA-256 hashes before installation. Changed files stay embedded. Download or hash failures
stop the build. It labels
the image `org.opencontainers.image.revision` with the commit it was rendered from, followed by
`-dirty` when the sources differ from that commit.

Keep the service on a private network. Pass its URL as `trawlUrl` to the library, or as
`FLARESOLVERR_URL` to the CLI and the HTTP server. `TRACKING_CHROMIUM_PATH` enables the
separate local Chromium transport.

Leave `PROXY_URL` unset: when it is set, TRAWL sends every sessionless `/v1` request through it
with no direct fallback, so a proxy outage fails the adapters that solve pages there. A carrier
that needs a proxy names one in its own request.

Cloudflare's check weighs the address a page is opened from, and can turn one address away while it
lets another through with the same browser. `TRAWL_EXIT_ROUTES` sends chosen sites through proxies of
their own:

```json
{"exits": {"one": "http://proxy-one.example:3128", "two": "http://proxy-two.example:3128"},
 "hosts": {"tracking.example.com": ["one", "two"], "www.example.org": ["two"]}}
```

A host's pages, its helper's included, take the first exit in its list that is not resting. One the
site turns away (a wall, or a page with a 403, 429 or 503), or that cannot be reached, rests ten minutes
for that host, and the next takes over in the same read when 15 seconds are left; three reads in a row
without an answer rest it half an hour.
Each further rest is twice as long, up to six hours, until the exit answers again.
A request that names a proxy or a session keeps its own, and every other host leaves from the
service's address. Each read logs one `exit.read` warning with the host, the exit's name and the
outcome (`answered`, `unanswered`, `refused` or `unreachable`), never the proxy's address. These pages'
static files are kept in memory as described below, since a proxy is often paid by the byte. A mistake
in the setting stops the start.

`REDIS_URL` configures the session cache. `AUSTRALIA_POST_BROWSER_LOCALE` overrides the browser
locale for Australia Post, `AUSTRALIA_POST_PROXY_FILTER=off` lets its proxied pages load
everything, `AUSTRALIA_POST_KEEP_COOKIE=off` makes each of its reads a new visitor's, and
`FFMPEG_PATH` selects SF Express's PNG decoder.

`BROWSER_SHUTDOWN_DRAIN_MS` lets accepted lookups finish when the container stops; by default
TRAWL interrupts them. It exits by force 30 seconds after the drain, so give the container a
stop timeout of the drain plus 30 seconds, or the supervisor kills it mid-drain. `GET /metrics`
reports the browser pool to Prometheus.

The image sets `BROWSER_BLOCK_ADS=false`. TRAWL's bundled uBlock Origin compiles its filter lists
in every browser the pool starts and updates them soon after, and page requests wait behind that
work for seconds. Carrier pages weigh the same with or without it. FedEx's browsers, which stay
open between lookups, keep it. `BROWSER_BLOCK_ADS=true` turns it back on.

The pool's browsers move the cursor along a human path at human speed: each mouse move or click
takes most of a second, however short. Helpers give a gesture the page checks one move, and
otherwise use a key or the element's own click handler.

Track123, Correios, China Post, ZTO, SF Express, J&T Brazil and J&T Malaysia wait for static files from far away.
Their helpers keep them with `kept-files.mjs` and serve them again in later lookups' fresh contexts, as
a browser cache would. The lifetime comes from the file's cache headers, or a tenth of the time since it
changed when they state none, and is one day at most. A helper's store must hold every file its page loads:
a smaller one drops the first, which are the ones the page waits for, and logs one `kept-files.dropped`
warning with the host and the bound it met. Files marked private or uncacheable stay on the
network, as do files that vary by cookie; one that varies by another header, such as the browser's name,
is served again only to requests that send the same. J&T Brazil's page is an empty shell, the same for
every visitor, that names the site's scripts by release: it is kept for ten minutes at most. SF Express's
page is the same for every number, which stands in the address's fragment: page and files are kept for the
two hours SF's own delivery network keeps them.

The image sets `LOG_LEVEL=warn`. TRAWL's request log includes the page path, where some
carriers put the parcel number; `LOG_LEVEL=info` turns that log on. The lines it writes at every level
name a page by its host alone. Each tier that fails, is
blocked or times out logs a `tier.failure` warning with the page's host, its status, the page's HTTP status and
the error it caught: the error's name and the first line of its message, up to 200 characters,
without URLs or query strings and with runs that could be identifiers masked.
FedEx's captured API refusals leave the browser tier successful. A separate
`fedex.api-refusal` warning records the API status, browser slot, session reuse,
session age, time since the browser's previous lookup and verified lookup, and
lookup count on that browser. With more than one captured reply, it gives the reply count
and whether the lookup ended accepted. It also times the loaded page, the filled form, the submission
and the first reply, and says whether the cookie banner and the form's menu took a click.
It contains no parcel identifier, response body or cookie. The
`fedex.session-end` warning records why a context closes, its age and lookup count,
and whether a lookup in it was ever verified. It distinguishes expiry and browser
loss from an unreadable or inconclusive reply, without identifiers or response content.
A `fedex.session` warning records each context opened for a lookup, with the browser's
lookup count and the time since its previous lookup and accepted one, and the first lookup
the edge accepts in it, with that lookup's phase timings: what passing the edge's check costs.
Both count the new contexts that ended unaccepted since one was last accepted, across browsers.
On the retry worker the refusal, the acceptance and the end of a context also name its proxy
gateway by its position in the list, from 1, so refusals can be told apart by exit.

TRAWL drops a reply that reaches its request deadline. The image ends its own waits and
TRAWL's CAPTCHA solvers 2.5 seconds before it, so a page behind an unsolved widget and
the replies already captured are still returned.

TRAWL's reCAPTCHA audio solver stops as soon as Google's challenge frame shows its
automated-traffic page or refuses an answer. It reads both from the frame's class names, so a
widget in any language counts. An automated-traffic page also pauses audio for six hours
across the service's solver copies, Poste Italiane and DHL Poland helpers. Skipped lookups
do not extend the pause; a wrong transcription does not start it. Except on Poste Italiane's
page, which is not opened, clear tracking replies and forms already verified by the page still
work, while unresolved challenges stay available
to enabled provider fallback. With `REDIS_URL`, the pause survives service restarts and rollouts
in the existing Redis store. It keeps only the deadline, shared across solver copies and concurrent
service processes. Without Redis, or while it is unavailable, the pause stays in process memory;
an unavailable store logs a fixed warning. Each store operation is bounded to a quarter second.

## Tests

`npm run test:scripts` runs the offline capture and session tests. Live adapter tests need a
running browser service and references supplied through the environment. Browser challenges
and upstream limits can still prevent retrieval.

## Upstream releases

A nightly workflow builds this image on each new TRAWL release and reports in an issue
whether the patches still apply. `node scripts/trawl-upstream.mjs --write` moves the pins
to that release. Compare the service's answers with the pinned release before deploying:
a build does not show a changed deadline or a field missing from a reply.
camoufox-js 0.13 is pinned apart, by `legacy-camoufox.package.json` and its lockfile, and runs on
TRAWL's Playwright and Camoufox build: after an upgrade, check that the reCAPTCHA helpers still launch.
A `camoufox.desktop` or `camoufox.legacy` warning with the outcome `failed` or `pool` says a browser beside the pool did not start.

## License

This derivative is [AGPL-3.0](LICENSE), separate from the core package's licence.
[Matching source and redistribution](SOURCE.md).

Track718 has a Juxi-only helper for its guest detail page. It binds the selected Juxi carrier,
complete number, signed tracking request and WebSocket session, retaining the completed replies
without account or recipient fields. Other Track718 carrier selections use no helper.

## Independent FedEx retry worker

`node trawl/render-fedex-retry.mjs` prints a Dockerfile for a separate container on the
same pinned image, running `fedex-retry-server.mjs` with its own browser pool. `HOST`
defaults to loopback and `PORT` to 8192. Keep its endpoint private and the primary
service's deployment settings. It serves only the exact FedEx capture flow, one lookup per
browser, sharing no browser profile or session with the primary service.
`FEDEX_RETRY_POOL_SIZE` (one unless set, at most eight) is how many browsers it keeps warm;
while every one is serving a lookup it answers 503 with `Retry-After`. The image patches
TRAWL's pool as the primary service's install step does, so a lookup goes to a browser
holding a verified FedEx session, else to any browser; either way, to the one used least
recently. Verified browsers thus take turns, and none idles out.
FedEx's edge accepts about one new session in five while it works, and refuses them all in
spells of hours. Once six in a row end unaccepted, the worker paces new sessions: one per wait,
from thirty seconds doubling to thirty minutes with each further refusal. Chance alone gives
such a run about one time in four, so the first waits are short. A lookup that would need a new
session in between is answered 403 at once, with no context and no tunnel. The consumer receives it as an
`UpstreamHttpError` of kind `challenge` ("TRAWL while fetching FedEx returned HTTP 403"), which
the adapter does not retry; kept sessions still serve. The first acceptance ends the pacing.
`fedex_retry_unaccepted_sessions` gives the run so far. A worker started while another under
`FEDEX_WARMUP_PEER` serves goes on from that one's run, unless it holds an accepted session; one
started alone, as after a crash, begins at none.
A new session's page gets fifteen seconds to load and a kept one's twenty-five: past that the
lookup fails, and the adapter's next step answers it. FedEx's page can loop for ever in its browser's
page process, and then no page of that browser loads: after `FEDEX_STUCK_AFTER` (six) such lookups in
a row the worker replaces the browser. The pacing goes on as it was.
The `fedex.session` warning of a paced new session counts the lookups turned away before it, and
`fedex_retry_requests_total` counts them as `paced`.

The edge refuses some exits for hours while it accepts others. A gateway whose new contexts it
refuses three times in a row sits out two hours, then its next new context is a probe: another
refusal sets it aside again for twice as long, up to eight hours, and an acceptance clears its
record. Refusals by FedEx's API rather than its edge, and those of kept sessions, do not count.
A quarter of the gateways, and at least four, always stay in the turn: when fewer are left, those
set aside that come back soonest are taken meanwhile. The `fedex.gateway-benched` warning names
the gateway by its position and gives the time it sits out, and `fedex_retry_gateways` counts
the gateways in the turn (`open`) and set aside for the edge's refusals (`edge`) or a refused
login (`login`).

`FEDEX_RETRY_ROUTE` names the worker's route, `residential` (the default) or `datacenter`,
in its proof, health, metrics and browser pool. `FEDEX_RETRY_PROXY_URL` names one
authenticated gateway, or several separated by white space or commas, such as a list of
datacenter addresses. Each browser context takes the gateway that the fewest live contexts
use, in turn, and keeps it for its life, so lookups running at once leave from different
addresses; a denial never moves a context to another. Each context gets a loopback CONNECT
proxy that sends every tunnel through its gateway, to checked public addresses, without a
direct fallback. A tunnel opens only under the running lookup's lease: the request's `lease` id,
used once, and its `byteAllowance` (at most, and by default, 64 MiB). Each chunk is counted
against the allowance before it is relayed; the one that would pass it is dropped with every
tunnel of the lease. The lease closes when the lookup ends, when its caller goes away, or two
seconds after its budget, and between lookups the proxy refuses every tunnel, so a retained session carries nothing
while idle. The response reports the lease's page and API tunnel counts, tunnel bytes,
allowance and whether it was cut; DNS answers, URLs, cookies, gateways and the rendered page
never leave the worker. Each browser's tunnels open only under the lease of the lookup it
is serving. `/metrics` counts the tunnel bytes, leases by how they ended, refused tunnels
outside a lease, requests taken and those refused while every browser was busy, and gives
the browsers kept, live and holding a verified FedEx session, the lookups running, the wait
for a browser and the container's memory. Failed contexts and their proxies are closed together. `/health` gives the route,
the number of gateways and the browsers kept. Run one worker per route and use
`FEDEX_RESIDENTIAL_TRAWL_URL` and `FEDEX_DATACENTER_TRAWL_URL` in the consumer, as the
[FedEx adapter](../carriers/fedex/README.md) describes.

A gateway that refuses tunnels, as when its pinned exit goes offline, makes every lookup
fail after its deadline; one that refuses the login (407) sits out an hour, unless every
gateway does. The `fedex.gateway-refusal` warning counts a lookup's refused
tunnels, those for the page and API among them, and gives the gateway's last status and
the plain-token reason it names in an `x-…-reason` header, such as Webshare's
`x-webshare-reason`.

With `FEDEX_WARMUP_NUMBER` set to a public FedEx sample and `FEDEX_WARMUP_PEER` to the
worker's network alias, a new worker prepares a verified FedEx session before it opens its
port while another worker under that alias answers its health check, as TRAWL does for USPS.
FedEx usually refuses a new session, so without this a fresh worker's first lookups fail. It
looks the number up as the adapter would, at most five times and within two and a half
minutes, and listens once FedEx accepts one, when the attempts are spent, or as soon as the
other worker stops answering. A worker started alone opens its port at once and makes the
same lookups between its callers' own. Each lookup spends proxy bytes under its own lease.
Give the health check room for the wait (start period plus retries times interval above
three minutes). A `fedex.warmup` warning records whether the port was held, how the wait
ended, the lookups made and the duration.

With `FEDEX_WARMUP_NUMBER` set and more than one browser, the serving worker keeps a
verified FedEx session on every browser. FedEx refuses a kept session now and then; the
adapter's next read then reaches another accepted session rather than a new one, which FedEx
usually refuses. Every 15 seconds the worker looks for a browser without one and, while
another browser stays free for callers, looks the number up on it. After a lookup that FedEx
refused or that failed it waits 30 seconds, twice as long after each one in a row up to ten
minutes, and it makes at most 20 an hour. A `fedex.warmup` warning in the `spare` state
records each lookup: the browser slot, whether FedEx accepted it, the failed ones in a row,
the lookups that hour and the duration; `spare_capped` records the hourly limit.

On SIGTERM the worker closes its port, so callers connect to the worker replacing it, and
lets the lookups already running finish, up to 45 seconds, before it closes their tunnels and
its browsers. Give it a stop grace period above that.

J&T Brazil opens a fresh number-only guest form and solves its supported Tencent jigsaw in
the page. The hole is the piece's own picture under one even shade, so it is read as the one spot
where the page's image is the piece times a factor; a second spot that fits leaves the puzzle unread.
The widget must hold still and the slider's movement is measured. A refreshed challenge cancels the held drag. The helper keeps
verification and tracking separate, waits for the page callback after the widget disappears,
and captures only the matching whole-waybill POST. A reply with the history ends the lookup at once; a page
that asks nothing after its accepted puzzle, or gets no answer, ends it before the budget does. It enters no CPF/CNPJ or account/POD
flow, and retains no images, tokens, remarks, staff or recipient fields.

J&T Malaysia opens its tracker with the waybill in the address, and the page submits its own form. Tencent draws this
puzzle in a frame of another site, so the piece, the gap and the knob are read inside that frame and dragged on the page
around it. The gap is found as in J&T Brazil's puzzle. The first pixels of a drag show how far the piece runs for the
knob's way, which sets the rest of it. A picture without a certain gap is changed for another one, five at most, and a
refused drag gets a new puzzle, three drags at most. Only the page's POST of the whole waybill passes, with the ticket the
puzzle gave it. Its reply goes back as it is, a piece of the page; a refusal goes back as its status alone.

Flash Courier uses a scoped anonymous HTTP helper with the local CPU OCR environment. It binds the official form and returned shipment to the whole reference, caps fresh images and submissions separately, keeps cookies and answers in memory, and ends the subprocess within the caller budget. No browser context is opened for this route.

Correos de Costa Rica uses its current guest form in a fresh context. The form owns the
CSRF session and reCAPTCHA answer. The helper binds the whole main-frame POST and its
redirected result document, then returns only the shipment identity, the movement rows and
the names of the rows in the page's list, without their values. Signer details, cookies,
verification fields and page HTML stay in the context. An audio pause leaves one checkbox-only
attempt; an unfinished verification keeps provider fallback.

PasarEX ticks its tracking form's reCAPTCHA checkbox in a fresh context and sends the form's
own GET. Pictures the checkbox asks for go to the picture solver below, with up to 55 seconds:
Google can ask for several challenges in a row, and refuses the service's audio for hours at a time
while the pictures still pass. Audio comes last, outside the audio pause and only when the pictures
leave 15 seconds. The helper binds that one main-frame request to the whole number and returns the
order's number and its status groups of rows. The token, cookies and page HTML stay in the context.
A request's proxy carries the helper's whole fresh context, with the same steps.

The reCAPTCHA picture solver finds the challenge's target with YOLOX-M, an object detector
trained on COCO, run locally on the tiles of a screenshot of the challenge. It covers the targets
COCO names (bicycles, buses, cars, motorcycles, boats, traffic lights, fire hydrants, parking
meters) by the English words of the instruction, and takes a new challenge for any other target
or language. A whole picture split into squares takes the squares a detected box covers; a tile
that fades out is checked again once its new picture shows. A grid of separate pictures always
shows the target, and Google refuses an answer that finds none there, so the solver takes a new
challenge instead. It plays at most eight challenges and four waves of new tiles per lookup, within
the time given, and stops on Google's block. Each detection runs in a worker of its own, at most two
at once, and keeps no picture. It logs only its outcome, counts and target class
(`pasarex.recaptcha_images`). The model and its license are fetched by checksum when the image is
built.

Biman's waybills go through CHAMP's freight.aero tracker. The helper picks the airline its
prefix names in the page's own list, enters the serial and asks; the page then shows its
reCAPTCHA checkbox, which the helper ticks or, outside the audio pause, solves by audio. Once it
calls back, the page posts the lookup, and only that main-frame POST for the one whole waybill and
airline goes out, once. A check that brings no lookup within ten seconds ends the visit. The
helper returns each waybill's route, status and dated events, without weights; the token,
cookies and page HTML stay in the context.

Kuwait Post's tracker on moc.gov.kw sends its form to a Next.js server action. The helper waits
for the page's reCAPTCHA checkbox, enters the item code, ticks the checkbox or, outside the audio
pause, solves it by audio, and sends the form. Only that main-frame POST, with the whole code and
one token, goes out, once. The reply does not repeat the code. The helper returns its outcome and
each scan's country, event, wall clock, office and non-delivery details; the signatory, next
office, token, cookies and page HTML stay in the context.

moc.gov.kw sends its certificate without the DigiCert intermediate that signs it, and Firefox
does not fetch a missing intermediate, so the browser cannot open the site itself. The helper
relays the site's own requests over Node's TLS with the system roots and that intermediate,
which it bundles; reCAPTCHA and other hosts load directly. The relay keeps the page's cookies,
refuses redirects and images, and caps each response.

Ghana Post's local tracker posts its form back to its own page with a reCAPTCHA answer. The
helper enters the number, ticks the checkbox or, outside the audio pause, solves it by audio,
and clicks the form's button. The form's own script no longer loads, so the browser sends the
form as a native POST. Only that main-frame POST, with the whole number and one answer, goes
out, once. The helper returns the number the page names and the rows of its local and foreign
tables; the token, cookies and page HTML stay in the context.
