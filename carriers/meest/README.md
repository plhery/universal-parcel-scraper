# Meest

Tracks parcels on Meest's network, from its consolidation warehouses and partners abroad to
delivery in Ukraine and other countries, through the public tracker Meest's sites frame.

## How it works

Meest's Ukrainian site frames `https://t.meest-group.com/n/<number>`. That page's script posts
an empty form to `https://t.meest-group.com/get.php?what=tracking&test&number=<number>&lang=uk&ext_track=&chk=<check>`,
where the check is the MD5 of a salt written in the page's script, the number and the salt
again. The salt is the same for every visitor and changes from day to day; the lookup answers a
stale or missing check with an empty HTTP 400. The adapter loads the page for the salt, keeps it
for an hour and sends the page's request once per lookup. Without the page's `test` flag the
same rows come with older wording. A 400 for a kept salt sends the `refresh` step, which loads
the page and asks once more; a 400 for a fresh salt is a transport failure. No account, cookie,
CAPTCHA or browser is needed.

The XML reply has a result code and a table of every row that names the number as Meest's own,
the sender's, the label's or a partner's reference. Code `100`, "connection error", comes for
every number while the portal cannot reach Meest's system, and is maintenance. Any other code
than `000` is inconclusive, and an empty table is not found. Every row must name the requested number. A number found only as a
partner's reference, such as the one a final-mile locker network gave the parcel, brings that
parcel's rows under its own number and is inconclusive. Block pages, HTTP errors and malformed
replies keep their own failure kinds. Recognition uses the same lookup.

## Numbers

Meest's consolidation numbers are two letters, seven digits, two letters, five digits and a
final `G`. No other carrier's rule claims that shape, so a low-confidence rule routes it here.
iHerb numbers its parcels `IHB` and ten digits, and Meest's tracker answers those it carries
with their registration and collection. A low-confidence rule offers Meest for them beside
[HR Parcel](../hr-parcel/README.md), which delivers iHerb's parcels in Italy; recognition
settles which one has the parcel.
Meest's tracker also answers numbers of three letters, thirteen digits and `UA`, whatever the
letters: `ANS` for parcels posted in Poland, `LPP`, `RTZ` and `CCC` among them. No other carrier's
rule claims that shape, and a low-confidence rule offers Meest for it. A low-confidence rule also offers Meest
for numbers of `MGR`, two letters, ten digits and `YQ`, a consolidator's waybill whose parcels
its tracker answers from their registration in China. AliExpress is offered beside it, since
Cainiao follows the same waybill, and an AliExpress answer hands the parcel on to Meest.
Numbers of `MYCV`, an S10 serial and `GB` appear in an archived link to Meest's tracker, and its
tracker answered the parcels the app followed in that series, so a low-confidence rule offers
Meest for them once the serial's check digit holds.
The tracker also knows the S10 numbers other posts and senders give the parcels Meest carries,
which stay with the postal routing, and partners' references of many shapes. The adapter takes
six to forty letters and digits with at least one digit; anything else is invalid without a
request.

## Notes

Meest's American site frames `tracking-iframe.meest.com` instead, whose JSON reply merges and
drops scans, shifts the days given without a time and words its "not found" by language. It is
not used.

The page asks a second request, `get.php?what=tracking_info_n`, for the shipment's details under the
id its rows carry. A parcel followed from a partner's feed alone has a shared id of zeros and no
details. The adapter sends the same request, in English, once the history is read: it is optional and
bounded, so the history stands when it fails, and recognition leaves it out. It gives the weight, the
sending company, the service, the town the parcel goes to, or the whole address when a courier
brings it, the estimated day, Meest's own number for a parcel asked by its sender's, and the branch
a waiting parcel's scans don't name. Where the scans tell neither, it also gives that branch's
opening hours and its last day, which the page counts from today. An estimate in a form other than a plain date is named in
`unread_estimates`. The recipient's name stands in that reply, but the page never shows it, so it is not
read; their masked telephone number and what is left to pay have no field.

Rows carry their wording in Ukrainian, English and Russian. The adapter reads the English,
then the Ukrainian, and the English city and country as the place. A row's detail message follows its
wording in brackets, unless it holds an e-mail address. The one of a parcel ready for pickup is the branch
that holds it, its pickup point, kept once it is collected, and ends with the last day the
branch keeps it ("Keeping till 05.12"), its `pickup_deadline`; that day has no year and is the first one
from the row's own day on. A reminder of the wait names no branch, so the row before it tells both. A final-mile carrier's shop comes with its
opening hours there, and Meest's own branch with them in the row's note (`Status_Info`), of which nothing else is read; a week with
any part that can't be read gives none. The message of a parcel at customs, such as how long its papers take, or beside a problem is its `waiting_reason` too, but not that of a
branch it reaches on its way back. The page hides delivery attempts of code 1628 and the
Chinese consolidator's own registration; the adapter drops them too, and keeps once a scan two
feeds report. Codes come from Meest Post's client API documentation and the tracker. An American
sender's dispatch to Meest ("Shipped from New Jersey, USA") comes without a code among Meest's coded
rows and is read by its wording; a reply whose rows all lack a code is another service's layout on the
shared portal, [Polonez](../polonez/README.md)'s among them, and is inconclusive.

Clocks carry no offset and are kept as local times, as the page shows them. The American
frame reads every clock as Kyiv time, but a partner feed's rows repeat the clocks its partner's
API gives in UTC, so no one offset fits. The one exception is a Chinese consolidation's
registration (code 100) that names only `CN`: it repeats the instant AliExpress's logistics gives
its last-mile notice, in UTC, so it is read as UTC. A clock of `00:00:00` or `00:00:01` is a day without a
time, as the page shows it. The destination country comes from the rows when
they agree. A partner feed's "To be delivered to" or "Delivery by … with barcode" note gives the
delivery carrier once the catalog can place it, with that carrier's number, and so does a detail that
links the carrier's tracking page, as Nova Poshta's. "Local tracking" gives a number without its
carrier.

Polonez uses this same guest client with its own parser for its code-free rows;
its label ownership, wording and delivery legs remain separate from Meest's coded network.

## Limitations

Meest drops old histories, after which a number answers as not found. The estimated
delivery date comes only when the details fill it. A hyphenated sender number is sent without its dash.

## Links

The link opens the tracker's page for the number. Pasted links to it, to the `parcel-track`
pages of Meest's country sites and to the American site's tracking frame are read too.

## Live test

Set `MEEST_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/meest/adapter.live.test.ts`.
Optionally set `MEEST_UNKNOWN_NUMBER` to check a number the tracker does not know.
