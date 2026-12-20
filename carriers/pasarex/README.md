# PasarEX

PasarEX (Pasar Express) is a Bogotá courier running international express, air cargo and last-mile
delivery in Colombia, Chile, Panama and Barbados. It delivers Amazon parcels in Colombia. Its site
is pasarex.com.

## How it works

The tracker answers only after a reCAPTCHA checkbox. The checkbox passes without a challenge from
a residential address Google has not flagged; elsewhere Google asks for pictures, or for audio
when the visitor asks for that instead.

The `browser` step: with `PASAREX_DEVTOOLS_WS_ENDPOINT`, a Chrome reached over the DevTools
protocol, as [ARCHITECTURE.md](../../ARCHITECTURE.md) describes, opens the tracker page for the
number, ticks the checkbox, answers the audio challenge and sends the form. Its context leaves by
the proxy `PASAREX_DEVTOOLS_PROXY_SERVER` names in Chrome's form, `direct://` for the host's own
address when the Chrome runs behind a proxy. The clip is heard by the speech service
`SPEECH_RECOGNITION_URL` names: Google's speech API v2 `recognize` address with its key and
`lang=en-US`, as Chrome's own speech input asks it. Without that address, a checkbox that asks
for a challenge is not passed. Google often takes a right answer and still asks for more ("Multiple
correct solutions required"), and a clip the speech service cannot make out is swapped for another.
Google answers an address that asks for audio too often with a "Try again later" page, so the
Chrome asks for ten clips an hour at most, four in a lookup, and none for an hour after that page;
until then, and in a lookup too short for a clip, the step is left out.
The step keeps the reply to the form's request for the whole number and reads its page as the
helper below does. A checkbox not passed goes on to `trawl`.

The `trawl` step: the browser service opens `https://tracking.pasarex.com/?awb=<number>`, ticks
the checkbox and sends the form ([helper](../../trawl/pasarex-browser.mjs)). The service's picture
solver answers the pictures with a local object detector; audio comes last. The form sends
`GET /tracking` with `awb` and the checkbox's `g-recaptcha-response` token, and the page comes back
rendered on the server. The helper binds that one request to the whole number and returns the
number the page names and its rows. The token stays in the browser.

The tracker picks its language by the visitor's address, whatever the browser asks for: English
from Europe, Spanish from the Americas. The parser reads the English page, so a proxy has to leave
from outside the Americas. The helper asks reCAPTCHA for English whatever the page chose, since
the picture solver and the transcriber read only English; the Chrome's clips are English from
Europe.

A `retry` step reads the page once more through the proxy `PASAREX_BROWSER_PROXY_URL` names, such
as a European residential exit Google refuses less often than the service's own address, when the
first read did not get past the checkbox or its token was refused. Without it there is no second read,
and a history, a not-found or a rate limit never starts one. The read through the proxy never
falls back to the service's own address.

Once the own address has not got past the checkbox, lookups skip it for twelve hours: the read
through the proxy, still recorded as `retry`, comes first, or after the Chrome's read when that
fails in any way a later read may mend. The next one after that asks the own address again. That
address passes now and then however long ago it last failed, so the rest waits out no block: it
bounds how often a lookup spends a failing read there before the proxied one. A proxied read in
the rest that does not get past the checkbox or does not load ends it. Each browser service rests
apart, and a host that keeps adapters' holds (`keepAdapterHolds`) keeps the rest across restarts.
The helper still answers the pictures on the own address rather than giving up early: without a
proxy it is the only read, and the solver passes there often enough to matter.

## Notes

- The page groups its rows under its own statuses (DELIVERED, IN CUSTOMS PROCESS, COMMENTS, …),
  not in time order. The adapter puts them newest first. A row's status is broader than its
  sentence, and the map reads the sentence. A round that ended without trying the door is a delay,
  not an attempt, and an arrangement with the recipient while the round is out moves nothing.
- A row has a day and a second without a zone, on the clock of the station that scanned it,
  in Colombia so far; the rows keep them as wall clocks.
- `tracking.refresh` asks a parcel at most hourly, and four hours after a check that failed: a
  lookup that did not get past the checkbox spends a minute or two of browser reads, and asking
  again within the hour mostly meets the same refusal.
- The tracker's only notice, `Guía no encontrada`, answers both a number it does not hold and a
  token it refuses. The helper sends the token seconds after the checkbox issues it, well within
  its two minutes, so the notice reads as not found.

## Limitations

Without the Chrome or the browser service there is no lookup. The page has no ETA, weight, sender or recipient.

## Numbers

Amazon numbers of AMZPSR and nine digits name PasarEX (`PSR`). They were looked up on its tracker,
as archived copies show, the tracker answers them, and no other carrier's rules take the shape,
so the rule is high: PasarEX has no recognition step that could confirm a lower rule.

## Links

Tracking links carry the number as `awb` on tracking.pasarex.com.
The tracker has no number field of its own, so the catalog names no search page.

## Testing

`npm run test:carriers:live -- carriers/pasarex`, with `PASAREX_TRACKING_NUMBER`, optionally
`PASAREX_UNKNOWN_NUMBER`, and `FLARESOLVERR_URL` or the `browser` step's variables set outside the
repository.
