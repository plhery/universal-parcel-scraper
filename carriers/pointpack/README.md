# Pointpack

Pointpack parcels are tracked on its own tracker.

Pointpack is a network of parcel points in shops and petrol stations in Poland. Parcels sent from a
point travel with DHL or Poczta Polska, and its tracking page shows their scans beside its own. Its
site is pointpack.pl.

## Numbers

Its complaint form checks a Pointpack id as 10 digits, or S or PX and 10 digits. No public page
shows a whole number, so there is no rule. The adapter takes 6 to 40 letters and digits, as the
tracking page also finds a parcel by its partner's number.

## How it works

The tracking page asks `GET www.pointpack.pl/rest/api/v1/tracking/<number>` with the header
`PointpackSourcePortal: POINTPACK_WEB`, and so does the adapter, with no session or cookie. The
reply is a list of scans: a time, the operator, a status code, a place and notes. The adapter words
each code as the page does, from the code table in the page's script, and stages it. A lookup that
fails to reach the tracker or hangs gets one more try.

- An HTTP 404 whose JSON body names the tracking route with the whole number is not found, once an
  `OPTIONS` request shows the route still takes GET: a missing route answers with the same body.
- A list without a scan the page can word has no history yet.
- A 404 naming another number is inconclusive. Any other 404, a redirect, a refusal or a web page is
  an unavailable tracker, and HTTP 429 a rate limit.

## Notes

- The found fixture is synthetic, built from the page's script: no public number answers.
- The page drops a scan whose code it does not know, and so does the adapter. Notices and recipient
  choices, such as a new delivery day, keep the stage of the scan before them.
- A time with an offset is an instant; one without is kept as a wall clock.
- The notes are free text. Who took the parcel ("Odebrał: …") and the hours of a round ("Przewidywane godziny
  doręczenia: …"), as DHL writes them, are read. Other notes and the operator are not.

## Links

The tracking page opens a number from its path, as in `/sledz-przesylke/`.

## Testing

Set `POINTPACK_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/pointpack`. The not-found check asks an invented number, or
`POINTPACK_UNKNOWN_NUMBER` when set.
