# Correos de Chile

Tracks Chilean postal references through the anonymous tracking page. The
publicly documented developer API requires customer credentials and is not used.

## How it works

A fresh page request establishes a Liferay session and CSRF token. The adapter
then calls the page's tracking resource with the complete number and checks the
returned shipment's identifier, and its reference when it has one, before projecting scans. The resource
includes a large branch directory, so each response has a strict byte limit;
only the shipment detail is retained.

## Notes

The portal supplies scan wall clocks without offsets. They remain local-time
evidence rather than invented instants. They are Santiago's: in Chile's summer
time, Correios Brazil's copies of the same scans carry `-03:00`, Santiago's
offset then. The catalog clock is therefore Santiago's. It places a provider's
copy that has no offset, and 17TRACK's rows, labelled with Chile's winter offset
in summer too, are read on it ([17TRACK](../../providers/seventeentrack/README.md)).
Providers name the carrier "Correos Chile", and some "Chile Post" or "Chile Correos".

Future progress-rail markers, identity numbers, notices and the branch directory
are excluded. The name the portal gives a delivered parcel's receiver, `NombreEntrega`,
is `signed_by`. Free-form status text reads as a neutral update, so the shared wording
rules do not stage it, and keeps its own wording as `original_description`. A scan
whose whole wording is a known status keeps its wording and gets a stage. Admission, customs entry, delivery rounds and delivery
must also carry the portal's code. The scans of a parcel leaving Chile match by wording alone,
since providers and an [open-source client's example](https://github.com/josemontesp/correos-chile-npm/blob/277942058928b2101ea8a1a3777e282bfcb48252/ReadMe.md)
give them without one. The parcel app's review (`statusMap`) reads the same and marks
the neutral update a deliberate gap, whatever code comes with it. A direct answer
with no staged scan would read to a consumer as lost progress. A missing shipment response may also mean its
history expired, so it remains inconclusive.
Its not-found notice and a shipment detail with an empty history carry the reason
`portal_not_found`, so a consumer can tell the carrier's answer from an outage.

Radware's bot check sends a plain read that calls itself Chrome to its validation host, from
an address in Chile too. The same read under Firefox's name gets the page from many networks, so the
adapter uses that name. Some networks are still sent to the check, or refused, and any address is once
more than a few lookups come from it within two minutes; it then stays refused for about ten. The plain
read so keeps a pace of its own, four lookups in two minutes. One more waits for its turn when it has the
time, else it fails as our own pacing, which opens no browser. Set
`CORREOS_CHILE_BROWSER_WS_ENDPOINT` to a private Playwright Chromium service and it takes over
when the plain read is challenged, fails or lasts more than 22 seconds; an answer from the portal,
its not-found notice included, needs no browser. The browser
opens a fresh context, selects the offered hCaptcha text challenge, and submits
the normal verification and tracking forms. The page's separate reCAPTCHA check
still runs. A refused network or unsupported challenge remains a failure for
enabled provider fallback, as is a challenged plain read without a browser service. The browser
does not enable HTTP recognition.

hCaptcha follows a refused set of questions with a fresh one at once. A lookup
answers up to three sets, another only while the rest of the lookup still fits.

Exact arithmetic, digit and string questions are answered locally. Other questions
need `CORREOS_CHILE_TEXT_MODEL_URL`, a private OpenAI-compatible chat-completions
endpoint. Only the question is sent, without parcel data, tokens or browser state.
The small model follows a few worked examples better than rules. An answer to a
question that lists words must be one of them, or the model is asked once more with
the choices. A sink-or-float question is asked as whether the thing floats, and one
asking for the listed word that is not of a kind asks about each word on its own: the
model misreads both, but answers the plainer questions far more reliably.
The optional [model Dockerfile](text-model/Dockerfile) serves a pinned,
Apache-licensed Qwen model with llama.cpp; build it from this repository and keep
port 8080 on a private network. Point the setting at `/v1/chat/completions`.
Its Prometheus `/metrics` counts the prompt and answer tokens it has processed, which
shows how often the solver asks. Allow two CPU cores and 2 GB of memory. Both services
are optional; rejected answers retain fallback, and direct history can be shorter than
provider history.

The official mobile app reads the same shipment detail, with no session, key or
bot check, from `GET https://appmovil.correos.cl/api/tracking/tracking_code/{number}/list_status`.
That host takes no connection from outside Chile, nor from hosting networks in Chile, so the
adapter does not use it. An unknown or expired number answers there with an empty history.

## Numbers

The adapter takes thirteen digits, or an S10 number ending `CL` with a valid check digit, and
refuses other posts' numbers without a request, so a hand-off never asks it about one.

## Testing

Set `CORREOS_CHILE_TRACKING_NUMBER` to an authorized real reference and
optionally `CORREOS_CHILE_UNKNOWN_NUMBER` to a valid-looking unknown reference,
then run `npm run test:carriers:live -- carriers/correos-chile`.
