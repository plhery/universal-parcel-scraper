# J&T Express Brazil

The domestic Brazil network has its own tracker, separate from the Southeast Asian J&T
operations and J&T Cargo. Native retrieval uses its public number-only guest form through
TRAWL. The page owns request signing, Tencent verification and the final tracking POST.

The scoped browser helper reads the jigsaw's hole as the one spot that is the piece's own picture
under an even shade, which holds in plain and repeated scenery alike. It measures the piece's
movement against the knob and keeps generation checks through the held drag.
The drag is one cursor move: the service's browser takes most of a second over each move,
however short.
An ambiguous image abstains. It permits at most two drags and two bound tracking requests,
within the caller's deadline, and closes its fresh context. The helper abstains within
seconds and before any drag, so the adapter asks it up to twice more while the budget left still
holds another solved run: each new context draws another image. No provider
is asked about a J&T Brazil parcel ([COVERAGE.md](../../providers/COVERAGE.md)). Every answer
costs a solved puzzle, so the catalog asks for a refresh
at most every half hour, and an hour after a failed one, out for delivery included.
Challenge diagnostics distinguish an uncertain image or a changed drag from verification
that did not finish, using the final helper attempt's result.

The request and positive reply must name the whole domestic waybill. A successful reply with
an empty list is no history rather than a confirmed missing waybill: invented and long-past
waybills get one. A reply with no data at all is a waybill J&T lists without a scan yet, as it
answers for new labels awaiting their collection. Malformed replies, verification
refusals, rate limits and other HTTP failures stay distinct. A refusal that is neither a
challenge nor a rate limit stays a schema failure that keeps J&T's code and flag. An
unavailable tracking page or browser service is a transport failure. The adapter
retains every dated milestone and its provider code. Its wall clocks are Brasília time everywhere,
the western states included, where scans reach the tracker before their wall clock comes round
on the local one; they are read on Brasília's clock and kept.
On the way back to the sender, J&T opens each scan's line with "Retorno-". Those movements read as an exception, not as
the parcel still coming, and a delivery among them, or directly after one, as returned. Code 172 is the return scan:
the scans after it that come without a line are the way back too.
Each scan is worded with the line the tracking page shows for it, its bracketed city becoming
the place: J&T's status reads "Em transferencia" for every arrival and departure alike, while the
line names the centres. A round names its city after "O entregador" and a movement on the way back
after "Retorno-"; the head office ("[HQ]") is no stop but books the parcel on to a centre that has
just taken it in, so its scan has no place. The rest of the line is kept as J&T writes it: the courier's masked name,
the agency's or courier's phone number in the note that can follow, and who took the parcel
("Pedido entregue para …", "O signatário é [porteiro]"), which is also the result's signer. The
phone of the courier of the last visit ("entre em contato com o entregador da J&T: …") is
`courier_phone` until another scan follows, unless it is an 0800 line, J&T's own; J&T masks the courier's name to its first and last letter, which stays in the
line alone. The stage reads the first sentence alone. A scan without a line keeps J&T's status. J&T's developer page [lists the scan
codes](https://open.jtjms-br.com/#/apiDoc/logistics/query). Code 110, worded "Em transferencia" too,
is J&T's problem scan. Its line states the problem: a failed delivery reads as a failed attempt; a
failed collection, a problem in transfer or one on the way back as an exception. The line puts its
city in full-width brackets or spells J&T's label with dots and its Chinese name, read in words
without the name. A later scan moves the parcel on, and the problem stays in its history, except a
failed collection before the courier collected the parcel: the parcel was still its sender's, so it
reads registered. Code 210 is the intake of a parcel handed in at a J&T point, hours before the
courier collects it there, so it reads as received. Code 608 is its pre-clearance scan of a parcel
from abroad, also worded "Em transferencia": its line, kept, says whether it is the destination's
pre-alert, read as transit, or a customs step. Staff codes, signature images and proof-of-delivery
links are omitted. The browser helper leaves the reply's recipient fields and remarks out.

## Numbers

The guest flow answers fifteen-digit domestic waybills beginning with 888 or 99988. Every 888
waybill seen so far begins with 8880 or, in its next series, 8881, and no other carrier's
numbers begin with 8880, 8881 or 99988, so high-confidence rules file both series under J&T
Brazil ahead of BRT's and Yunda's fifteen digits. There is no HTTP recognizer, and a
browser check takes longer than recognition allows, so the rules file the number rather than
suggesting it: a parcel J&T Brazil does not know falls back to the other carriers.
A link to its tracker names J&T Brazil for those waybills only: a shop's eighteen-digit order number
pasted into the link is refused by the form, so it is detected on its own.
Other aliases and the CPF/CNPJ, account and proof-of-delivery branches are outside this adapter.
The same host's captcha-free `logisticsTracking/v2/getDetailByWaybillNo` refuses a number without the
recipient's CPF, and `trace/planTime`, the only place the site states a delivery estimate, asks for a
signed-in account.

Samples and provenance live in [`numbers.json`](numbers.json). The current portal's query
only opens the form; the browser helper fills it instead of assuming the query submitted it.

## Testing

`npm run test:carriers:live -- carriers/j-and-t-br`, with `JT_BR_TRACKING_NUMBER` and optionally
`JT_BR_UNKNOWN_NUMBER` supplied outside the repository. Use the compatible TRAWL service
with the J&T Brazil helper.
