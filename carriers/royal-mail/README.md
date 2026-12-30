# Royal Mail

UK S10 and domestic 2D-reference parcel history through the public tracking application. Automatic
tracking uses a fresh browser context. `ROYAL_MAIL_BROWSER_WS_ENDPOINT` selects a private
Playwright browser service; otherwise `TRACKING_CHROMIUM_PATH` supplies local Chromium. The same tracker
answers for [Parcelforce](../parcelforce/README.md), whose numbers this adapter also accepts,
including its 14-character `PB` parcel numbers, and for mail from abroad, which keeps the
sending post's S10 number once it reaches the UK.

## Retrieval

The browser opens the homepage, allows functional cookies alone and follows
its tracking link. The site's consent manager files hCaptcha under functional
cookies and withholds its frame otherwise, and the tracking application sends
no request without a CAPTCHA token; a withheld frame ends the lookup at once.
Consent reloads the page, so number entry waits until it settles. The tracking
page keeps the choice, so the adapter waits there for the consent button only
when the homepage showed none. Starting the context with the cookies the dialog
saves would spare the dialog and its reload, but Royal Mail's edge then refused
far more tracking requests, so the adapter makes the choice in the dialog. The
navigation link can be covered by the site's fixed header; the adapter follows
its validated destination in the same context.

The page obtains its own CAPTCHA token for the microsummary, then `Get more
details` uses the issued API session for history. When hCaptcha shows its
visible challenge instead, the page sends no request until a person solves
it. Without optional visual recovery, that context ends at once as a challenge. The application can refresh
an expired session itself. Tokens and cookies stay inside the browser. Opt-in browser recognition uses
the same lookup, requires dated activity and returns the history for reuse.
The carrier's launch settings and installed-version User-Agent are scoped to
this adapter.

Both replies must identify the requested `mailPieceId`. Missing or failed
details cannot become a history result; a valid empty events feed is marked
`summary_only`. Browser launch, queueing and retrieval share the caller's
deadline and cancellation signal, and the browser closes after each lookup.
A lookup takes at most 30 seconds of that deadline, or 50 seconds while visual
recovery works on a task it can read: the extra time goes only to solving and
to the history after an accepted answer. An edge refusal, an interactive CAPTCHA
or a 429 can trigger one retry in a fresh context, on the other browser service
when there are two, when at least 15 of the 30 seconds remain. The retry requests
the same history and records the first failure as its recovery reason. In its busy
hours Royal Mail's API answers a share of all requests with 429, naming no wait,
whatever the address, the number or how many lookups ran before, and the next read
usually gets the history; a 429 that names a wait is not retried. Nor are schema
errors and confirmed answers. An unavailable browser fails fast.

## Notes

- Summary categories and individual scan codes have separate meanings. The
  sender's despatch notice and a booked collection are registrations; a
  collection or a Post Office drop-off is the acceptance. Mail handed in at a
  parcel hub or a mail centre, or a collection one of them receives first, has
  none, so that first receipt is its acceptance, as the summary's "We've got
  it" says. A
  first receipt elsewhere keeps its in-transit stage, as the summary does.
  A receipt worded as an acceptance after a scan that moved the item, such as
  a post abroad telling its lodging again after the item left, is in transit.
  A category groups several scans: "Ready for Delivery" covers the delivery
  office's receipt and the day's round, and "We've got it" covers the
  acceptance and the mail centre's receipt after a Post Office, locker or
  postbox drop-off. When the summary repeats the newest scan and that scan's
  code places the parcel further along (the receipt after a drop-off, the
  round, customs), the code's stage stands. Receipts after a first receipt,
  the acceptance itself, stay under "We've got it". "Delivery attempted"
  repeating a scan that keeps the item for collection or redelivery reads
  as ready for pickup.
- The summary names the newest scan's code, wording, clock and place as the history does. The
  history can lag it by minutes, a delivery missing from it, so a summary scan newer than every
  listed scan is added as that scan.
- A summary can come with neither a status nor a category. The newest scan then gives the parcel's
  status, or the event the summary names, once the events reply is in.
- A scan can come with its code and clock but no wording. It is left out of the history, and its code, where the
  map knows it, gives the parcel's stage when the summary has none.
- An item sent to a Post Office for collection gets the delivery office's delivery scan, then
  "Delivered to your collection point" (`EVKLC`, `EVKLS`), then the branch's "Available for collection".
  The first two are the way to the branch and read as transit. A delivery scan followed straight
  by "Available for collection", without the hand-over, is that way too. A summary that calls the
  item ready to collect while the hand-over is the newest scan makes that scan ready for pickup.
  A parcel shop says
  "Ready to collect" (`PSPLA`) and then "Parcel collected" (`PSPLC`), the recipient's
  collection and so the delivery, as a branch's "Collected" (`EVPLC`, `EVYCL`) is.
- The place of the scan that keeps an item for its recipient is the `pickup_point`: a branch, a locker or a
  parcel shop, while it waits and once it is collected there, and the delivery office of
  "Available for redelivery or collection" while it waits, with DO and CSP in full. That office can also
  send the item to the door, so a delivery names it only on a Customer Service Point's collection. A scan
  without a postcode gives the name alone: Royal Mail's branch finder searches around a postcode, not by name.
- An item leaving a Customer Service Point ("Collected and Signed at",
  "Collected From Your Customer Service Point") gets no stage: these scans came
  just before a booked redelivery's round, and they could as well be the
  recipient's own collection. The same wording under the code the summary
  turns delivered with is the recipient's collection, and so the delivery, as
  is one of these scans when the summary calls the item collected on it.
- After a booked collection, "Delivered to Your Customer Service Point" (`EVNLC`) and the
  collection the system marks as failed (`EVFNA`) get no stage: they came before Royal Mail's
  first "Item Received", days before the recipient's delivery. Nor does a collection the courier
  could not make because the parcel was not ready (`EVCNA`).
- "Item Retention" (`EVNRT`) is the delivery office keeping an item. Right after a round it means the round came back
  with the item, which is in transit again until the next one; after a hold for a fee it gets no stage.
- A round that could not deliver to the address it was given (`EVKAI`) or to its recipient (`EVKGA`) is
  a failed attempt. When its wording sends the item back to its sender, as "Incorrectly addressed.
  Returned to sender." does, the scan starts the way back, an exception: the item can still go out
  again.
- The summary "Returned to sender" is the return once it is later than the scan that sends the item
  back. At that scan's own time the sender does not have the item yet. Filed over a failed round with
  words that name no return ("Sorry, we couldn't deliver your parcel"), it reads as that failed
  attempt, since the item then went out on a round again. Once a mail centre scans the item after
  that round, it is an exception, those scans included: the sender does not have it yet.
- A delivery's scan time becomes `delivered_at`. The details reply's
  destination country becomes `destination_country`.
- An estimate whose start and end clocks fall on its day becomes that window;
  otherwise, or when the window opens at midnight, it is the day. An item that waits to be
  collected or goes back has none.
- The postcode Royal Mail appends to a Post Office branch in brackets is a part of the
  scan's place of its own. A partner abroad can place a scan by its postcode alone, or by the
  first half of a Canadian one, which is then followed by the destination country. When the reply
  names no destination, a ZIP code is followed by the country its earlier scans abroad name:
  its state's clock dates the scan, where the scan before it can be in another zone.
- The arrival of mail from abroad can be told twice within seconds, as the centre's own receipt
  (`EVDAV`) and as the destination post's (`EVJOE`), under two names of one site. It is shown once,
  as the centre's.
- A scan abroad names its country as, or after, the place. A European partner's
  scans carry a clock twice the UK's offset ahead of UTC under the UK's offset,
  whatever the country's own clock: Central European time in summer and UTC in
  winter, as the destination posts' own scans show. Swiss Post's keep Swiss time all
  year. So does an unplaced scan "in
  the destination country" bound for Europe; they are read on that clock, and
  the summary's copy of the newest scan follows. A partner's facility can go by
  its bare name: it is abroad when the wording puts it in the destination, when
  it comes after "Item Leaving the UK" on an item bound
  for a European country (a Dutch delivery office's arrival came a minute after the
  partner's scans before it, on their clock), or when it comes before the scan that
  leaves a European country of origin ("Item Leaving overseas"). A bare name shaped like Royal
  Mail's own facilities (`MC`, `DO`, `HWDC`) stays on the UK's clock. Beyond
  Europe, the label is the scan's instant, as at home: the South African post's
  own tracker gives a South African office's scans the same instants on its clock.
  Australia and the United States are the exceptions: Royal Mail labels a partner
  office's wall clock with one offset per country wherever the office is, central
  Australia's standard +09:30 and Eastern standard -05:00 all year, as Australia Post's
  and USPS's own scans of the same items show. Such a scan, placed in the country or at
  a USPS facility ("ISC EXAMPLE CITY CA (USPS)"), or after "Item Leaving the UK" by a ZIP
  code alone or no place, as a delivery office's are, keeps that wall clock in `local_time`
  for its place to date: read as the label's instant, a receipt at USPS's service centre
  in Los Angeles came three hours early.
  Offset-free or invalid clocks remain in `provider_time_text`; sorting requires
  every event clock to resolve.
- The app identity policy in [identity.ts](identity.ts) lets a scan whose wall
  clock now carries another offset take over the row stored under the UK's
  label, and the reverse, by provider code and location, for Royal Mail's
  parcels and Parcelforce's alike. A parcel can be filed under either brand, so each brand's
  scans take over the rows stored under the other's.
- Markdown emphasis is removed from summary and scan wording. A scan that ends where the
  page shows its place ("Arrived at", "Due to be delivered today by") takes the place;
  without one, "at" names a Royal Mail office and "by" is dropped. The identity policy lets
  the reworded scan take over its stored row by instant and provider code.
- Delivered wording is kept as Royal Mail writes it. The name after "Signed for by", on the
  delivered scan or else the summary, becomes the signer. "Delivered by" can name the office
  that delivered, so it gives no signer. The page names who signed, and shows the photo and the
  place on a map, only for the recipient's postcode; none of it is asked for. Issued credentials
  are not read.
- The summary's longer sentence (`summaryLine`) says why an item waits and what Royal Mail does next: at customs, on a
  problem and after a missed delivery it is the `waiting_reason`. At any other stage it repeats the scans.
- "Pending" is also the category of an item at customs abroad, one whose address the round could
  not reach and one readied for another round. Its own words, or else its newest scan, then give
  the stage.
- The history's summary links the post of the destination before the item has left the UK. It names
  no delivery partner: the country and the number already propose that post.
- Royal Mail's unable-to-confirm answer (E1142), its reply for a reference it cannot locate,
  remains inconclusive and carries `portal_not_found`: an item can be unknown until its first
  scan. Its answer that the reference's service is not tracked (E1283) is inconclusive too.
  A service that only confirms the delivery shows nothing before the first attempt (E1284):
  Royal Mail lists the item without a scan. Its other codes about the reference (E1 and three
  digits) are inconclusive, not an endpoint out of order: one parcel's answer says nothing
  about the next lookup. Another HTTP 404 does not establish parcel absence.
- While the tracking application is down, its page answers 200 with a "Service temporarily
  unavailable" notice in place of the form. The lookup ends there at once as maintenance.

## Explicit browser-service calls

The dedicated WebSocket service runs the same tracking flow and parser as the local browser.
It takes precedence over local Chromium when `ROYAL_MAIL_BROWSER_WS_ENDPOINT` is set, including
for browser recognition. The browser's own platform sets its User-Agent. Queueing, connection
and retrieval share the lookup deadline; disconnecting disposes that lookup's contexts while
the supervised browser process stays available for the next call. Cookies and issued tokens
are not shared across lookups.

Run `parcel-scraper royal-mail-browser` on a host whose ordinary Chrome is accepted by the
tracking service. Set `TRACKING_CHROMIUM_PATH` to that browser, `ROYAL_MAIL_BROWSER_PORT` to
its local port, and `ROYAL_MAIL_BROWSER_WS_PATH` to a private random path of at least 32 URL-safe
characters after the slash. The worker binds to loopback. Carry it over an authenticated private
tunnel and configure the resulting endpoint on the caller. The client preserves the worker's
loopback Host header through the tunnel. Both ends need the same
`playwright-core` version. Keep the path and endpoint outside source control and logs.

`ROYAL_MAIL_BROWSER_HEADED=1` gives the worker's Chrome a window, for trackers that answer only
such a browser. It needs a display, which can be a virtual one such as `xvfb-run`'s.

`ROYAL_MAIL_BROWSER_HEADED_WS_ENDPOINT` names a second worker whose Chrome has a window. Each
lookup's first read picks one worker, the headed one for `ROYAL_MAIL_BROWSER_HEADED_PERCENT`
percent of lookups (50 by default), and its retry reads on the other: the edge refuses one
browser's sessions in runs, through which a retry on the same browser seldom gets. A lookup
skips that retry while the edge refused the other worker's last three reads within ten minutes:
the edge then refuses the address both workers share, and a retry seldom gets through. Step
telemetry names each read's window and attempt. Removing the variable returns every lookup to
the first worker.

The worker needs process supervision and an available host. If it is unavailable, tracking
fails as transport and enabled providers follow their normal fallback route. The local browser
remains available to installations without a dedicated endpoint.

`RoyalMailTracker` also retains the experimental TRAWL path when configured
with `trawl` and no local `executablePath`. It is excluded from
automatic routing. Constructor calls remain summary-only by default; pass
`fullHistory: true` for the separate events flow.

## Mobile API lead

The official [Royal Mail APK](https://play.google.com/store/apps/details?id=com.royalmail.app.droid)
contains the native request builders in .NET assemblies shipped in an ABI split.
Guest tracking uses `https://api-app.royalmail.com`, with
`/mailpieces/microsummary/v1/summary/{id}?returnExtendedData=true` and the separate
`/mailpieces/v3.1/{id}/events` read. Both request builders send an application
identifier, an issued anonymous bearer token and `X-acf-sensor-data` from the Akamai SDK.

The token request posts `grant_type: anonymous`, `scope: tracking` and `device_id`
to `/login/v1/tokens`. The standard host, `https://api.royalmail.net`, issues
anonymous tracking tokens with its own login application identifier. That token
does not unlock the protected tracking routes. The app uses a separate login
identifier on the protected host; requests with that identifier and the correct
body, but without SDK sensor data, receive an HTML 403. A token alone does not
establish a working HTTP-only tracking session. Application configuration and
tokens stay outside Git.

## Limitations

`ROYAL_MAIL_GEMINI_API_KEY` opts into hCaptcha recovery through Google Gemini
Flash-Lite, for one drag or for clicks on a task's targets. Only the cropped verification
widget reaches Google. The adapter writes no keys, images, answers or issued proof to files
or logs. Recovery keeps the original guest session, with one solving attempt per lookup and
no new attempt after a verification refusal. A click task may span two pages: after its first
page is answered, Next shows the second, whose image is read afresh, with at most two model
requests and twelve clicks per lookup. A task it cannot read, such as typed text, a third page
or another layout, is exchanged for another through hCaptcha's own refresh, at most three
times and only while six seconds remain before the 30-second cap. An unreadable task does
not spend the attempt: the retry's fresh context may meet a readable one.
Ambiguous plans, a plan whose action differs from the prompt, and changed images remain
challenges for provider fallback.
An image from a widget refresh the adapter did not ask for is discarded before inference;
the frame, generation, prompt and image geometry must still match before input, Next or
submission.

`ROYAL_MAIL_GEMINI_LOG_VERIFICATION=1` writes fixed verification labels, counts,
timing and a bound-history flag to stderr. Accepted verification without history
is not a recovered lookup. Explicit `RoyalMailTracker` instances can use
`captchaVision.onVerification` instead of logging. Neither interface includes
puzzle content, credentials or parcel identifiers.

Akamai or an interactive CAPTCHA can block anonymous retrieval. Browser build
and network affect access; enabled universal providers can handle a failed
direct lookup. The edge resetting the tracking request is reported as a
challenge with the reason `edge_refused`, and it also refuses lookups that follow each other closely, so the
catalog asks for at most one refresh an hour. `ROYAL_MAIL_BROWSER_PROXY` applies
an `http://` or `socks5://` proxy to local browser launches. With
`ROYAL_MAIL_BROWSER_WS_ENDPOINT`, the remote worker controls its own network route;
this proxy setting does not change it.

Domestic 2D references have 21 characters (two hexadecimal, seven digits, twelve hexadecimal), or 16 or 11
hexadecimal ones: the lengths Royal Mail's own page takes. They remain low-confidence candidates because their
shape can overlap unrelated identifiers. The adapter asks for any 11 characters with a letter, since 11 digits
alone are more likely a British phone number. Detection offers those that open with 0 or 1, a digit and a 0, as
the ones the tracker answers for do. Sixteen digits, an F and four digits are FAN Courier
International's, but for those starting 32, the common prefix, which detection offers Royal Mail
first and FAN Courier International second. Printed spaces and hyphens are stripped
before submission. Other barcode formats and postcode-gated delivery options are
outside this adapter's scope.

## Testing

Set `ROYAL_MAIL_BROWSER_WS_ENDPOINT` or `TRACKING_CHROMIUM_PATH`, plus `ROYAL_MAIL_LIVE_TRACKING_NUMBER` and optionally
`ROYAL_MAIL_UNKNOWN_NUMBER` outside the repository, then run
`npm run test:carriers:live -- carriers/royal-mail`.
