# DHL eCommerce Poland

DHL's domestic parcel network in Poland, formerly DHL Parcel Polska. German
DHL Paket is [dhl](../dhl/README.md); the Benelux network is
[dhl-ecommerce-nl](../dhl-ecommerce-nl/README.md).

## Retrieval

The guest API at `mojdhl.pl/api/dhl/public` issues a request challenge, then
accepts the number and its proof at `shipment/status`. The response must name
the whole requested number and contain one shipment. An empty shipment list
without a number type confirms absence; several shipments are ambiguous.

With the optional TRAWL service, the adapter uses that shipment's confirmed
waybill to request scan history from `sprawdz.dhl.com.pl`. A fresh context
rejects optional cookies, completes the page's reCAPTCHA flow, and submits
its form. The captured POST and the returned history must both name the
waybill. Form tokens and self-service links are excluded before the browser
response leaves the service.

The API and the history page answer in English or Polish. The API is asked in
Polish (`Accept-Language: pl`) for a Polish reader (`language` `pl`) and in
English for every other. The page words its scans as the `lang` it is opened
with (`en-gb` or `pl-pl`) says, and keeps that language in a cookie for the
form; the browser service opens either. The adapter opens it in the reader's
language too.

The browser step includes the API confirmation. If history retrieval fails,
`direct` returns the confirmed summary with the browser failure recorded.
Without TRAWL, `direct` asks only the API. A connection failure can retry the
complete HTTP lookup with a fresh proof. HTTP recognition always uses this
HTTP-only path. It also knows a parcel booked and not scanned yet, dated by the
latest day gone by in the answer, so that an old label does not win over another
carrier's parcel under the same digits.

## Data and limitations

The API supplies the current status, sender and delivery estimate. Its receipt
time is an instant; posting dates are calendar days. The estimate is the
delivery hours the portal shows, as instants on the Polish clock, else the
planned day. A redirected parcel, and one in the five other statuses the portal
shows no delivery day for (`isHiddenStatus` in its script), has no estimate: the
day the reply still gives is not one DHL promises. History rows retain
facility-local clocks without an invented offset, including international scans.
Unknown history wording remains unclassified. A delivery's sentence names who
took the parcel ("The shipment received by …"): it stays in the scan's words and
gives `signed_by` while the API calls the parcel delivered, for its newest delivery
only. Without the history, the API's description of a delivery can
name the signer too. The scan of a parcel waiting at a DHL BOX locker or DHL POP
point gives its name and address as `pickup_point`, kept once the parcel is
collected there and not once it goes back, and while it waits its opening hours,
one span a day after the day's short name in either language. A day the sentence
leaves out stays unknown.

The API's status takes the stage of its code, else of its timeline step. A
parcel a DHL BOX locker or DHL POP point holds stays on the step "For
delivery"; its sentence, "Parcel is waiting to be collected" or "Przesyłka czeka
na odbiór", reads as waiting for pickup. A parcel whose sentence is "The shipment is
on its way" or "Przesyłka jest już w drodze" is in transit even where the timeline
still stands on "Posted". A redirect moves nothing and can come
before the posting, so its code has no stage of its own. Without a posting date
(`dateOfPostingUtc`) the parcel is not on its way, even where the timeline says
`Route`.

The timeline's step "Return to the Sender" is the way back, an exception; the
parcel is returned on "Delivered to the Sender". A return DHL announces after a wrong address abroad is an exception, not the end:
DHL can withdraw it, and the API's status then goes back to `Route`, with the
parcel on its way to the recipient.

DHL can call a parcel returned to its sender while the receipt time is still to
come, and the history page then lists the return's end at that time. It is the
plan, so the parcel reads as on its way back, in the history page's words for
it, and the scan is held back until its time. It stays as a planned step, and
its clock is named in `written_ahead`, so a universal provider's copy of it is
set aside too.

DHL rewords a scan in place: a terminal arrival later gains its planned
delivery day. History scans carry no code, so the identity policy in
[identity.ts](identity.ts) lets a scan at the same instant and named place take
over its stored row, when the match is unique both ways. The page lists a
terminal arrival and its sorting at one minute and place, so there two scans the
map reads as different stay apart unless both are terminal arrivals. A scan without a place,
as the page can leave a terminal's name blank, takes it over when both are terminal arrivals,
or when the map reads both wordings as one scan, as it reads a scan in
either language. The page translates some places too, so a scan at another place
takes the row over only on that same condition.

The DHL-specific helper uses TRAWL's native checkbox and audio solver.
A carrier-scoped copy retains the upstream algorithm and replaces its raw debug
output with fixed diagnostic events. Unsupported challenges and failed
verification retain the API summary. A solved checkbox alone is insufficient:
tracking requires a matching, nonempty history response. No recipient
postcode is needed for scan history. Each history lookup
solves Google's audio challenge, and Google refuses a host that asks too
often, so the catalog's `tracking.refresh` asks consumers to check a parcel at
most hourly, and two hours after a failed check. While Google pauses the audio challenge
for the service's address, the helper still clicks the checkbox, which sometimes passes alone.

Detection suggests eleven-digit waybills whose last digit is the check digit of
DHL Paket's Identcode: weights 4 and 9 alternate from the left over the first
ten digits. DHL does not document it for Poland, but every waybill archived
from its trackers passes it. Other accepted references, including
JJD licence plates, require the carrier to be named. Allegro Delivery numbers,
`AD` ones before a request and any the portal names as Allegro Delivery's, are
refused with the reason `other_carrier` because Allegro tracks that service.

## Testing

`npm run test:carriers:live -- carriers/dhl-ecommerce-pl` checks a synthetic
missing number. Set `DHL_ECOMMERCE_PL_TRACKING_NUMBER` privately to test a real
shipment. Also set `FLARESOLVERR_URL` to test full history through TRAWL.
