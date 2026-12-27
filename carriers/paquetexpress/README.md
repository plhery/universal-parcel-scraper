# Paquetexpress

Tracks Paquetexpress parcels in Mexico through the history service behind Paquetexpress's own
tracker.

## How it works

The tracker at `www.paquetexpress.com.mx/rastreo/{number}` asks
`cc.paquetexpress.com.mx/ptxws/rest/api/v1/guia/historico/{number}/{token}?source=WEBPAGE` for the
parcel's history. The token is a fixed value the page and the Android app send for every visitor;
no account, cookie, CAPTCHA or browser is needed. The adapter sends one GET with an ordinary
`Accept` header, which the service needs, and does not follow redirects. A request that fails to
reach Paquetexpress is sent once more within the budget.

The reply is a JSONP call, `Resultado([...])`, around the rows of the history, oldest first. An
unknown number gets an empty list, which is the only missing parcel. A refused token gets one
`ERROR DE ACCESSO` row and stays inconclusive, as do redirects and HTTP 404. Rate limits and other
HTTP errors keep their own failure kinds. Recognition uses the same lookup.

The page first asks the service's latest-event route and then the history; the Android app asks
the history alone, as the adapter does. While a parcel waits at its branch, the adapter also asks
`guia/historico/ultimoevento/{number}`, the only route that names the destination branch's code, and
`sucursal/{code}`, which gives that branch's address. The two requests share four seconds at most,
and the parcel is answered without the branch when either fails.

## Numbers

Tracking codes are eleven to thirteen digits, and the adapter takes ten to fourteen. Every
eleven-digit code seen, on the tracker's archived addresses from several years, is one series
starting with 01, so `paquetexpress-2` takes eleven digits only from it. Paquetexpress publishes
no layout or check digit for the codes, and other carriers share each of those lengths, GLS and
PostLogistics among them, so `paquetexpress-2` only suggests Paquetexpress for a code, and
recognition asks it about one only for a parcel looked up from Mexico or when a provider names
it (`servedCountryLookupsOnly`): codes looked up elsewhere have been other carriers'. A guía is
the issuing branch's code, three letters and two digits as the service names its branches, then
the series, two or three letters, and a sequence. `paquetexpress-1` offers Paquetexpress for a guía
at low confidence, so preflight asks recognition, from any country. The rule takes the sequences
seen, five to seven digits after two letters and six after three; the adapter takes four to nine
after either. Other shapes are invalid without a request.

A parcel's label prints its guía with six more digits, the parcel's place on the guía and the
number of its parcels. The adapter asks the service for the guía in it and names that as the
canonical number. The rule takes such a label only for a series of three letters, the one kind seen.

The service also matches shippers' references and answers with the parcels they belong to. Rows
count only when their tracking code, or their guía, is the number asked; any other parcel is
inconclusive. A guía covers every parcel on it, and a delivered parcel does not settle one still
on its way. Asked a guía whose sequence starts with a zero, the service answers with the rows of
the guía it stores without that zero: that is the same guía, and the answer names it as the
canonical number.

## Notes

- Rows carry a code, Spanish wording, the scanning branch's town and two clocks. Codes are mapped
  in [status.ts](status.ts); other codes go to the shared wording rules. A cancelled pickup request
  moves nothing, and the rows the tracker hides are dropped. A parcel the recipient collects at
  the branch waits for pickup once its destination branch receives it, and that branch's name and
  address are the `pickup_point`. The page asks a branch numbered 70 or 80 as the same town's 01, and
  so does the adapter.
- The wording names people. Whoever took the delivery, after ", recibió", stays in the scan's
  words and is returned as `signed_by`. The sender, whom a driver collected from, after "A", or who
  made the label online, after "POR", is cut from the words and returned as `sender_name`, without
  the account number some names open with. Unmapped wording is cut at the first
  such word or comma, so that a name does not decide its stage, and kept whole in
  `original_description`.
- The recipient's city, `ciudadDestino`, is returned as `receiver_address`. The service is the
  delivery type in the page's words, to the door or to a branch. The guía is the shipment's number;
  its parcels are listed when the guía itself is asked, as a tracking code's answer holds that
  parcel alone.
- The backend stores each scan on central Mexico's wall clock and returns it as an epoch stamp
  read at UTC-6, so stamps from before Mexico ended daylight saving time are an hour late. The
  adapter reads the stored clock in Mexico City's zone for the instant. The row's `hora` is the
  branch's clock, a whole number of hours from central time, and sets the offset each scan is
  shown with; the printed date can be a day off, so the date comes from the stamp.
- The estimated day is shown until the parcel is out for delivery, or while it is out for delivery
  when the shipper asks the tracker to show it, as on the tracker. It is dropped once the parcel
  waits at its branch or is delivered, and stays once the day has passed, unless a visit failed or a
  problem or return came since.
- The rows also carry the shipper's reference, and the page shows the signature, the delivery
  receipt and the sending branch's address from other routes. None of them is read; scans are placed
  in the scanning branch's town.

## Limitations

Shippers' references are not tracked.

## Links

The search form opens `www.paquetexpress.com.mx/rastreo/{number}` (`/en/rastreo/{number}` in
English), which shows one parcel; the library reads the number from such a link and builds it.
Several numbers searched at once are joined with hyphens in one address, and the library leaves
those alone.

## Live test

Set `PAQUETEXPRESS_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/paquetexpress/adapter.live.test.ts`.
Optionally set `PAQUETEXPRESS_UNKNOWN_NUMBER` to check a number Paquetexpress does not know.
