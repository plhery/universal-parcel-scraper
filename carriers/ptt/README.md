# PTT

Tracks PTT items, PTT Kargo parcels and international mail among them, through the anonymous
shipment query of PTT's own mobile app.

## How it works

The app posts the barcode as JSON, `{"barkod": number}`, to
`https://pttreklamws.ptt.gov.tr/PttBirlesikMobil/takip/gonderiSorgulav2`. The adapter sends that
one request with `Accept-Language: tr`: for other languages the service words its notices in
English, while scans stay Turkish. No account, cookie, key, token or browser is needed. A
request that fails to reach PTT is sent once more within the budget.

The reply carries a result code and must name the whole requested barcode. Code 1 with the
notice "Girilen barkoda ait hareket bulunmamaktadır.", or its English form, is the only missing
item; another notice or code stays indeterminate. Code 2, "Geçersiz Barkod.", is a
barcode PTT rejects. A redirect is PTT's firewall turning the request away to its home page and
is a challenge. Block pages, empty replies, HTTP errors and malformed replies keep their own
failure kinds. Recognition uses the same lookup.

The tracking window on `www.ptt.gov.tr` reads a different service on `api.ptt.gov.tr`: an
invisible Cloudflare Turnstile check, whose token `POST /api/TrackingToken` exchanges for an
`X-Tracking-Token` header, then `POST /api/ShipmentTracking` with the number as a JSON string.
`gonderitakip.ptt.gov.tr` redirects to that home page. The adapter reads neither.

## Numbers

PTT Kargo numbers are `KP` and eleven digits or thirteen digits; international items use the UPU
S10 layout. The app's field takes thirteen characters. The adapter takes `KP` numbers, thirteen
digits and S10 codes with a valid check digit, from any country; anything else is invalid
without a request. The service itself does not check S10 or EAN check digits and answers a
mistyped code as having no movements.

`ptt-1` claims the `KP` shape. Detection names PTT for the parcel, EMS, tracked and registered
items it issues (`ptt-own`: C, E, L or R first, `TR` last, a passing check digit), which its
service answers. The issuer of other S10 codes does not establish who delivers them, so detection
keeps those with the generic postal carrier and the low-confidence `ptt-s10` rule makes preflight
ask PTT about them. Thirteen digits are shared with several carriers, so no rule claims them. PTT's
own thirteen-digit barcodes start with 2, GS1's range for numbers kept inside one company, and end
in an EAN-13 check digit: the low-confidence `ptt-2` rule offers PTT for those, and preflight asks
it only about parcels in Turkey.

## Notes

Each scan carries PTT's Turkish wording and no code, the status in capitals with a reason or a
relayed foreign event around it. The adapter maps the wording with Turkish letters folded to
Latin ones; wording the map does not know goes to the shared wording rules. PTT's list of
statuses, each under its group
([copy](https://github.com/ahmeti/ptt-kargo-api/blob/HEAD/03_PTT_Durum_Kodlari.md)), settles that
an item handed to a PTT office, "PTT İşyerine Teslim Edildi", is not delivered: the recipient
collects it there. An official notice left with the neighbourhood's headman waits there too.
A delivery names after a slash who signed for the item, masked. The scan keeps that name and the map reads the
wording before it. The reply's masked recipient name is read, and so is the masked name of who
took a delivered item, from the delivery's wording when its own field is empty. An item from abroad lists
its customs charges in lira, which become `import_charges` when they add up to the reply's total: the tax
with its stamp duty, and PTT's own fee for presenting the item to customs. A delivered item keeps them,
and the reply has no field for whether they are paid. Its postage, its
offices of acceptance and delivery and its sender, whose stars name no one, are not. An instruction given for the item,
"Talimat Verildi" such as a new holding period at the office, and the label printed for it, "Talimat Etiketi Üretildi", move nothing, nor does the
office taking the item out of its store beside its wait there, "Depodan Gönderi Çıkartıldı": each
keeps the stage of the scan before it, which sets the parcel's.

Scan clocks carry no offset and are kept as local times. Domestic scans are on Turkish time.
The events a foreign post relays for an item sent abroad name the country instead of an office,
and the app gives them three hours after that post's wall clock: it reads the wall clock as UTC,
as PTT sends its own scans to the postal union, and gives it on Turkey's clock. Kazpost's own
copies of its scans and PTT's website give the wall clock, which the adapter keeps. The country of
an incoming event abroad, "(Gelen)" or "(Inb)", is the one the item is sent to. A `KP` number or a
thirteen-digit barcode is a parcel within Turkey, its destination except on a return; an S10 number
of PTT's can go either way, so none is told before an event abroad.

An item its destination sends back is delivered to its sender with the recipient's wording, "Teslim
Edildi". For an S10 number the adapter follows the countries: the return starts when the country that
could not deliver the item sends it abroad, or at the first scan back in the country that issued the
number, and ends if the item is sent out again. An item passing through a third country is on its way.

A scan's place names the office, its unit, the province and the district. A centre's own scans
give the centre as their unit, whose name ends the centre's, and a district PTT does not have
reads "null": the unit is kept once and the "null" left out.

The pickup point is the office named by "PTT İŞYERİNDE", where an item waits after a failed
delivery, while it waits there or once it was collected there; abroad and in relayed events a scan
names only the country, so there is none. An office holding an item nobody
collected, "(MEVKUF)", is an exception. The weight is given in grams and kept in kilograms.

17TRACK relays PTT's statuses in its own English, such as "PTT in the workplace" for "PTT
İŞYERİNDE" and "Distribution" for "DAĞITIMDA". Rules scoped to PTT
([scoped.ts](../../core/status/scoped.ts)) read those renderings as PTT's map reads the Turkish.
Others relay some in another English without naming PTT, such as "Handed to the delivery person";
the providers' wording rules read those.

## Limitations

The app's service accepts connections only from Turkish networks, and so does the website's
`api.ptt.gov.tr`: elsewhere the connection times out or is reset, which stays a network failure
rather than a missing item. Tracking from outside Turkey needs a Turkish egress.

The reply has no estimated delivery date or service name.

## Links

The link opens PTT's home page. Its tracking window asks for the number, so no link opens one
parcel.

## Live test

Set `PTT_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/ptt/adapter.live.test.ts`.
Optionally set `PTT_UNKNOWN_NUMBER` to check a barcode without movements.
