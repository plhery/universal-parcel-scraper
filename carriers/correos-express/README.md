# Correos Express

Its former name, Chronoexprés, is an alias. Tracks 16-digit shipment references through the anonymous public tracking form,
and the 23-digit parcel labels. Other reference formats use the universal
providers. Both lengths end in a GS1 check digit, which detection requires. The
tracker also answers 16-digit shipments without one that open with the year and
month they were issued in (`26` or `27`, then `01` to `12`), and detection offers Correos
Express for those too. It does not offer it for other 16 digits that fail the
check, but the adapter takes any 16 digits, so a provider that names Correos
Express for them, or Ship24's Correos de España, points to it.

## How it works

One form POST returns the shipment label and its scan table. Both the visible
label and hidden shipment field must match the requested reference. No session
bootstrap, postcode or browser is needed.

Alongside it, one GET reads the same history from the Correos group's keyless
localizador (`localizador.correos.es/canonico/eventos_envio_servicio/{number}`),
which correos.es's own tracker reads. It gives each scan its clock to the
second and a situation code such as `X060000V`, but no locality. The form stays
the primary source: the localizador adds codes and missing explanations to its
rows. When the form fails, or answers for a shipment it has
forgotten, the localizador's history answers alone, without localities or
instants. The form gives up a moment before the lookup's budget ends, so one
that hangs still leaves the localizador time to answer.

The form (`s.correosexpress.com/SeguimientoSinCP/search`) words its scans in
Spanish, and in Portuguese at `search-pt`, where correosexpress.pt's tracking
box posts, with the same scans, clocks and places. It has no other language.
A lookup whose `language` is Portuguese asks the form there and the localizador
with `codIdioma=PT`; any other asks both in Spanish (`codIdioma=ES`). The localizador also words scans in English and French, but
the form, which gives the localities, does not. The status map reads both
languages. A Portuguese page with a label the map does not read is asked for
again in Spanish, and stands if that fails. A localizador scan whose situation
the map has no Portuguese label for keeps its Spanish one. The delivery estimate
is read on both pages. A scan stored in one language takes the
other's wording in place, at the same instant and place, and one stored with its
label alone takes the words after it. A scan the
localizador gives alone and the form's row of its situation, less than a
minute apart, are one scan whichever was stored first, so an answer from
either source does not repeat the other's scans. A scan stored under the
neutral wording takes a label only at its own place, since the localizador
also lists scans the form leaves out. Some of its scans have neither a code
nor a word where the form has a label: alone, it tells such a scan only when it
is the newest.

## Notes

The form looks an input up as a shipment number and as a sender's own reference,
so a short input can return someone else's shipment. That is why the label and
the hidden field must both echo the request. A 23-digit parcel label opens with
the shipment number less its check digit, then gives the parcel's position, the
destination postcode and its own check digit. Its page names that shipment, so
the label is accepted when the hidden field echoes it and the visible label
shows the shipment it opens with, which becomes the canonical number. Several
live replies bind this. A Portuguese label opened with another first digit than
its shipment's, so only the next fourteen digits must agree. Some senders'
shipments have a twelve-digit number instead, which shares nothing with the
label: it is accepted when the localizador names the same shipment and lists the
label among its parcels, and it is not reported, since the form could take
twelve digits for another sender's reference. The postcode never leaves the
label.

The localizador must echo the whole number. Asked for a label, it names the
label's shipment and lists the label among the shipment's parcels; both are
required. It serves the whole Correos group, so its history alone counts only
when every coded scan has a Correos Express situation code.

A localizador scan pairs with a form row only when the pairing is the only one
possible: a coded scan with the row of the same minute and situation, an
uncoded scan with the one row left in its minute. The localizador has no
admission scan, so admission rows keep their minute. A coded scan in a minute
the form does not show is added.

Scans retain the carrier's newest-first order, and unresolved labels remain
provider text. Neither source states a zone or offset, but a depot's clock reads
the civil time of the place it is named for: only on that clock does every scan
an archived page shows fall before the page was captured, and every later scan
after it. A scan whose locality names a depot of mainland Spain, the Balearic
Islands, Ceuta or Melilla is dated on Madrid's clock, one of the Canary Islands
on the islands' clock, and one of mainland Portugal on Lisbon's. An island
depot's scans reach the form minutes after their time on the islands' clock,
never an hour before it. The form writes a depot as its town with a number or
one more word (`BARCELONA2`, `VALENCIA SUR`), and a sender's town with its
province (`DOS HERMANAS - SEVILLA`). The head office (`CENTRAL`), which records
the pre-advice, keeps Madrid's clock for a parcel bound for Portugal too: its row
shows before Lisbon's clock reaches its time. It names no town and is left out. The form can name the pre-advice
after the destination depot instead; when every depot of the parcel is Spain's,
that row keeps the head office's clock, as a pre-advice for an island depot shows
before the islands' clock reaches its time. A change of
destination, which customer service records in Madrid and the form names after the
depot that holds the parcel, is on Madrid's clock at a Portuguese depot too. An admission row
names the sender's town rather than the admitting depot, and the scan of its
minute can name the hub the parcel leaves for, so that minute is dated only when
all its places keep one clock. Scans of the Azores, whose clock no archived page
settles, keep their wall clock, as do a Canary town written beside another
place, places both countries name, other towns and the localizador's scans
without a locality. A form row keeps the minute the form shows, as an instant or
as a wall clock: the localizador's seconds come and go with its availability,
and a consumer dates a wall clock, so a scan must keep one clock from one check
to the next. The newest scan's instant is the last update, and the delivery's
when it is the newest scan. Calendar estimates retain date-only precision while
the delivery is active; estimates older than the latest scan are omitted. A
rescheduled round does not establish dispatch.

A scan's description is its recognized label, the fixed sentences the
carrier explains each situation with and whatever else the form writes after
them, such as a courier's note or a pickup point's name and address. The point
is also the `pickup_point` while the parcel is on its way to its shelf, waits
there or was collected there; one brought to the door has none. The form can name
its network first (`PUNTOS CORREOS`, or `OFICINAS CORREOS` for a post office),
which is left out.
A sentence about the parcel in its place, one the form words anew, is no point.
A failed delivery round has no label, only a note that opens with
"Su envío no ha podido ser entregado" ("Não foi possivel entregar o seu envio")
and then gives the reason; it is a failed attempt. The stage is read from the
label, and the page prints a few of them for two situations that only the
sentence after them, or the localizador's code, tells apart: `EN REPARTO` also
for the drop at a pickup point, `EN DESTINO` also for an incident being solved
with the sender and a delivery to arrange first, and in Portuguese `EM DISTRIBUIÇÃO` and `EM ARMAZÉM` also for
the new round and the failed one that the Spanish page labels apart. Such a row
is read as the situation it tells and keeps its printed words. The drop at a
pickup point stays out for delivery, as the page words it, until the parcel is
available there. Other scans with missing or
unrecognized labels are described as neutral tracking updates, so an older
delivery does not become current; their wording is their original one. The
delivery PIN is read as the pickup code, except on a returned parcel, whose page
keeps it, and a delivered parcel's proof-of-delivery name as its signatory. The
localizador's `nombre_cliente` is the recipient's name. It also gives the
weight of a shipment of one parcel, in kilograms with decimals, where Correos's
own parcels have whole grams in the same field. The labels of the shipment's
parcels bind a label to its shipment and are not reported, since each holds the
recipient's postcode. Contact fields and the signature are not read, nor are
the localizador's reference and cash-on-delivery amount.

The initial page contains every error message hidden in its markup. A form
negative requires the server-selected no-history code and the matching request
echo. The form gives the same negative for a shipment it has forgotten, so it
is a not-found only when the localizador has no trace of the number either.
The localizador now and then denies a shipment it holds, so it is asked once
more before that. When it cannot be read, its failure is the answer.

The Android app tracks through an account-bound API that needs a client code,
and its replies carry recipient details, so it is not used.

Ship24 names Correos de España, its parent's post, for Correos Express parcels. Beside a number
that a Correos Express rule fits and none of Correos's rules does, that name points to Correos
Express.

## Testing

Set `CORREOS_EXPRESS_TRACKING_NUMBER` to an authorized real reference and optionally
`CORREOS_EXPRESS_UNKNOWN_NUMBER` to a valid-looking unknown reference, then run
`npm run test:carriers:live -- carriers/correos-express`.
