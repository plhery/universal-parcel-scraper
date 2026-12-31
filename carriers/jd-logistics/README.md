# JD Logistics

Each waybill is asked where its series is kept. Mainland series (`JD` followed by `0`, `JDJ`, `JDK`,
`JDV`, `JDVA`–`JDVC`, `JDVE`, `JDVF`, `JDX`, `JDAP`, `JDAZ`) go to the public domestic tracker through TRAWL; the
international feed does not hold them. `JDAP` waybills carry mainland parcels, cold-chain medicines
among them, and the domestic tracker can ask phone digits for them as for the other series. `JDW` goes to
the international website's anonymous feed. A JD series not seen yet asks the feed first, then the domestic tracker when the
feed holds nothing. Without TRAWL, and for HTTP recognition, every series asks the feed. HTTP
recognition reads the feed's empty answer as unknown, except for a series the domestic tracker
may hold, which it leaves to browser recognition. A series is a route, not evidence: the response must confirm the
whole identifier.

A label's larger barcode is the number of one box: the waybill, the box's place and the count of
boxes between hyphens, such as `<waybill>-1-1-`
([a packing app's notes from JD's open platform](https://github.com/PackingProof/PackingProof-Desktop/blob/main/docs/jd-barcode-recognition.md)).
JD's trackers find the waybill, so the lookup and the link take it out of the box's number
([number.ts](number.ts)), with or without the hyphens. This covers the series with a letter after
`JD`; a box of a `JD0` waybill is all digits after `JD`, as other carriers' numbers are.

An international order also has a number of JD's own: `FS`, the year, two characters and twelve digits. The
international feed answers it as it answers the order's `JDW` waybill, and 17TRACK names that feed "JD Worldwide".

## How it works

One JSON POST queries the website's international tracking proxy. The parent reference must
match the requested number and list as many waybills as it counts, one per piece. Pieces travel
together but are scanned one by one, so pieces whose newest scan is the same step are read as one
history with each piece's scans; pieces at different steps stay inconclusive because selecting one
could show another piece's progress.

The domestic step, `trawl`, opens the official order-search page in a fresh context and uses its
own search, guest session and service-selected verification branch. The service asks every guest
to click one icon, whatever the browser or network. The current page opens the puzzle as soon as
it has a guest session; the older one asked `needVerify` first, and the helper serves both. Its single-icon worker may refresh up to three
times after uncertain matches, within the same session and lookup deadline. A fourth uncertainty
stops without submitting an answer or sending a history request. Worker failures
and submitted refusals are not retried. Accepted verification must still belong to the original guest session;
only then may the page query `trackNoPin`. The current page first posts
`batchQueryWaybillCheckResult` for the waybill. When the check passes it, the page posts
`trackNoPinNew` with the waybill, session and proof and no phone digits, and only that request
gets through. Otherwise the page asks for the last four digits of the recipient's or sender's
phone, as it does even for a number JD never issued. A lookup that brings them (`phoneDigits`, optional)
sends them in the address's fragment, and the helper types them once into the page's dialog, whose search is then
the only one let out. Without them the helper stops there, and the lookup is
inconclusive with the reason `phone_required`. A search that shows nothing for the digits is
`input_required` with the reason `phone_digits_mismatch`, unless JD says it holds no data for the
waybill, which stays inconclusive. The helper also permits the normal proxy request
when the service itself selects the branch without verification.
When a prompt mask falls outside the accepted foreground size, verification diagnostics
keep only its pixel count; puzzle images and mask data are not logged.

JD's page now and then hangs until the helper's 20 seconds for it are over, before anything is asked, and loads at the
next try: a lookup with 20 seconds left then opens it once more. One that hangs again ends as a transport failure, like the
first, and only a page that had loaded runs out of the lookup's time.

A declined verification is not remembered: the matcher declines puzzles, not waybills, so the
next lookup opens a fresh session.

Domestic replies require exactly one matching `rawWaybillCode` and an explicit `exists`; the
new search lists it under `obj.trackData` and may leave `exists` out. Only a bound
`exists:false` is not found. Empty or refused replies stay inconclusive, and
browser failure or abstention leaves enabled providers available. No login, map,
attachment or proof-of-delivery route is entered. HTTP recognition never starts this browser
step; browser recognition is a separate opt-in.

The domestic page displays `createTime`, otherwise `trackDay` with `trackTime`. An epoch or
explicit offset keeps its instant. A clock without an offset stays local; the page's language
does not establish its zone. The page lists scans oldest first, and they are read newest first:
mainland China keeps one clock, so local clocks sort as they are. Clocks stop at the minute: a centre's
arrival and departure of one minute read with the departure as the newer, whichever JD lists first, and so do
a warehouse's or shop's packing, the collection and the parcel's first departure, in that order. A scan shows JD's sentence with
the courier of the round (`courier_name`, `courier_phone`), the station's phone, who took the parcel
(`signed_by`, until the parcel moves on or goes out again) and the place or person it was handed to; the sender's address on the courier's collection (`取件地址`), JD's notice about hidden
numbers and its thanks are left out. Its place is the site the sentence says the parcel
reached, left or is passing, or the station that collected it, never the next stop. A service point whose arrival asks for the pickup code
is the `pickup_point`, also once the parcel was collected there. The waybill's `receiverName`, or the recipient a sentence names,
is `receiver_name`, and the address of a round agreed with them (`派送地址`) is `receiver_address`.
Each scan keeps its `state` as its provider
code, and the states recorded in `status.ts` give its stage. Another scan's stage is read from the step
its sentence words, without the people it names (`wording.ts`). The newest scan decides the
status, but a scan that only names a contact tells no step and never does. Providers relay these scans without the state,
some of them without the site's name, and the shared wording rules read JD Express's collection,
arrivals and departures as those states do. Wordless rows with
valid clocks are omitted; the remaining history is marked incomplete so enabled providers can
fill it. A reply with no scan that tells a step stays inconclusive. Invalid clocks and malformed rows
still fail, and a capped history is also marked incomplete.

For international history, each scan keeps its operation code as its provider code and takes its stage from it
(`status.ts`); a scan with an unknown code is classified by its wording. An order shipped from
JD's own warehouse abroad is accepted there while it is picked and weighed, then handed to a
last-mile partner such as GOFO, whose steps JD relays. GOFO's label comes under a code JD has
shown with that step alone, and GOFO's loading at a hub, before its delivery station, under the
code of JD's courier out with the parcel, so their wording decides them rather than the code.
On a line from China, the parcel is accepted while JD's warehouse there receives, weighs and
consolidates it. The clearance agent's collection at the port of arrival ("Cleanrance agency
picked") and the hand-over to the local carrier are in transit. The departure from the warehouse
ends with the last-mile partner's number ("Tracking no …"), which becomes the delivery tracking
number and leaves the wording; a row stored with it keeps its row. The waybill names the partner beside it, as
"GOFO" with the site of its network in the United States, which that number and the recipient's country tell apart
from GOFO's other networks.
The newest scan decides the status. A new round JD agrees with the recipient ("已与收件人约定新的派送时间"),
or names after it found the address closed for a holiday ("预计下次派送时间"), gives its day as the expected
delivery until a later scan ends it. The out-for-delivery wording names the courier with their phone (`courier_name`, `courier_phone`), and the
waybill's `receiverName` is `receiver_name`; the signature's picture (`podUrl`) is not read.

A scan's location is its city and its country in English. JD names the country in Chinese in
`routeCountry` on some scans, by its full name or a usual short form, and in English in
`routeProvinceName` on its international lanes, so either gives the same name. A country read
neither way stays as written; a province adds nothing, but a US state's code follows its city. JD's warehouses abroad give the country's
ISO code in `routeCountry` ("DE"): it dates the scan as a name would, and the location keeps it as
written, as rows stored before it was read show it. A city that is the country itself, such
as Hong Kong, Macau or Singapore, stands alone.

Each scan's wall clock is local to the scan, whatever zone the request names. A scan also
carries epoch milliseconds and a declared fixed offset (`UTC+3`). It is dated, in that offset,
only when the epoch reads as its wall clock there. Every country its place fields name must
also have a single zone known here, and that zone must keep that offset at that wall clock,
neither skipping nor repeating it. In the United States any of the country's zones will do: the
delivering carrier's own copies of the same scans show the offset JD declares there is the site's.
A scan declared in UTC is an instant in any country read here: JD's distribution centres in Germany file
some of theirs so, and read as local clocks they would stand before the warehouse's departure. Beside the shared single-zone table, the parser knows Saudi
Arabia, Kuwait, Qatar, Bahrain, Oman, Egypt and Macau, so a Saudi scan is dated at +3 and
stays local at +8. Another country spanning several zones (Australia, Indonesia,
Brazil), one not known here, or a country field read neither way keeps the clock local. So does
a place naming no country read here, such as a Chinese province and city without a country or
an abbreviation like `KSA`. Only a scan with no place at all, such as the order's creation, is
dated on its epoch and declared offset alone. A collection (`FMPU`) that declares China's offset, but
names a place in another country, a day or less before the next scan on China's clock, was made in China: it
keeps that clock and loses the place. A fully dated history is ordered by instant, ties
in JD's order; any local clock keeps JD's order, newest first.

## Limitations

Domestic recovery needs the TRAWL image with the JD helper. Its conservative matcher supports
one observed image geometry and declines other puzzles; it does not promise verification on
every lookup. Public unattended history has been observed for JDJ and JDAZ on the older page;
the current page asked a guest for the last four digits of a phone for every waybill tried, so
the step answers only with the digits, or for a waybill its check passes. Once the page asked them of one waybill,
every waybill without digits gets that answer without a browser read for a day, so the reader and the providers
that can still answer are asked at once. The first lookup after that day reads the page again, which shows when JD
stops asking. A lookup with digits always reads the page; refused ones rest for a day. JD does not say
whether refused digits are wrong or the waybill is not in its network yet. Domestic clocks without a stated offset remain unresolved. Other domestic service variants
can require recipient inputs and are not followed. The international feed's empty
answer remains inconclusive with `portal_not_found`, never proof that a parcel does not exist.
A scan without an epoch is not dated from its declared zone alone.

## Testing

Set `JD_LOGISTICS_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/jd-logistics/adapter.live.test.ts`.
