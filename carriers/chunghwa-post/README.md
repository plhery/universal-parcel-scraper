# Chunghwa Post

Reads Chunghwa Post's international postal tracking through its official app's guest flow,
with the public image-CAPTCHA flow as fallback.

## Retrieval

The [official Android app](https://play.google.com/store/apps/details?id=tw.gov.post.mpost)
opens `/pstmail/webview` with `Type=2` and the whole item as `MailNo1`. A fresh cookie jar
retains that guest lookup; `initDataFromWebview` must repeat the same item before
`queryFromWebview` reads its history. This mobile operation does not use the web form's
CAPTCHA verdict. Its parser requires a completed response and the whole item with dated
scans; the CAPTCHA parser still requires accepted verification. No account token is used.

The mobile attempt stays within eight seconds and reserves time in the existing lookup
budget for OCR. An unavailable or inconclusive mobile result falls back with a separate
cookie jar. A rate limit or explicit, identity-bound absence stops the lookup.

The [official tracker](https://postserv.post.gov.tw/pstmail/main_mail.html) opens a session
through `SessionServlet` and creates a four-digit JPEG through `jcaptcha` with a fresh UUID.
The adapter uses the shared local [OCR model](../../core/transport/text-captcha-model/README.md).
It preserves the original reading when it contains four digits. Otherwise its own worker
removes long grid lines, compares the original and cleaned images at their natural proportions,
and decodes digits only. Competing character scores keep uncertain readings from outranking
clearer ones. Image processing adds no carrier requests.
It posts the same UUID, answer and one whole item to `EsoafDispatcher`, using the public
client's `EB500200` query envelope. One fresh challenge is allowed after an unreadable or
explicitly refused answer. Cookies and verification material stay within that lookup.

For this fallback, the server must confirm verification and repeat the requested item. The parser keeps scan
wording, event codes and processing locations. The official client's script says which field it shows beside
which scan. Why customs or the outward office holds the item or a round failed (`REASON-E`, `-H`, `-L`, `-X`)
and what happens to it next (`METHOD`, `METHOD-X`) stand in brackets after the scan's wording; a
follow-up that begins with a return puts the item on its way back. The follow-up of an item the outward
office does not hold is its ordinary next step and is left out. The name a delivery gives (`SIGNAME`) signed
for the item. A scan at an office of exchange abroad names the office's town beside the country where the
places list knows it (`EXCHAT`). The day an exported item is to leave (`FLDATE`) is a planned step while
the export is the newest scan. The dispatch-bag numbers, the office the item goes to next, whether an
import is taxed and the flight number, which the client no longer shows, are not read. Only the server's
explicit absence message for the requested item is not found.
The posting, the arrival at the outward office of exchange and the export carry scan templates,
so readers of other languages get them in theirs.

## Clocks

Scan times carry no zone. A scan made by one of Chunghwa Post's own branches is dated on
`Asia/Taipei`: Taiwan keeps one zone without daylight saving. The branch is read as the
official client reads it: a branch code of digits or a `TW` office of exchange, on a row that
links no other post's website. The tracker's notes say a scan in the destination country is
on that country's local time. A row at an office of exchange abroad is dated on the clock of the
airport its UPU code names (`USLAXA`); another row
abroad, which names the country and links its post, keeps its wall clock in `local_time`, as does
a row whose branch code is missing or of another form. The destination country is that of the
newest scan at an office of the 寄達國, which also settles the clock of a delivery without a place;
before one, the country the scans in Taiwan state beside them from the posting on, titled 寄達國, or
目的地 for mainland China.

UC letter post comes back in a shorter list of a status, a country and a clock for each row. A row
in Taiwan, or naming no country, is dated on `Asia/Taipei`; a row naming another country keeps its
wall clock. A row without a clock is a step still to come and is left out. The forecast
arrival in the destination country (`預計抵達寄達國`) is dated, but it is no scan: it is a planned step.
Both rows name the destination country.

## Returns

A cancelled export (出口國際郵件交寄註銷) is an exception: the item goes back to its sender, who
posted it at the office where the tracker then delivers it. The moves and the round at Chunghwa
Post's branches after it are the return under way, and their delivery is the item returned. A
fresh posting, an export or a scan abroad after it ends that reading. ParcelsApp's relayed copy is
read the same way, until a fresh posting or an export.

## Numbers

Detection names Chunghwa Post for the EMS, parcel, registered and tracked-letter S10 items it
issues, C, E, L or R first, and for its express items to mainland China, which the tracker's
notes number FT or FZ beside EE and EZ: TW last and a passing check digit. No public FT or FZ
number is known, so that suffix and check digit follow its other series.
The tracker's notes say U letter post cannot be followed online, so detection leaves UH items
with international mail and its UH rule is low-confidence. The adapter still takes them when
Chunghwa Post is named: the tracker answered one with the scan a universal provider had. A
successful reply must confirm the whole item. The tracker does follow UC letter post: it answered
one with the carrier's acceptance, the dispatch, the export and the destination country, the
rows a universal provider relayed. So detection names Chunghwa Post for UC items issued in
Taiwan too; its answer ends at the destination country. Other U series remain unsupported.

Mail from abroad keeps the sending post's number. Chunghwa Post's
[ePacket page](https://www.post.gov.tw/post/internet/Postal/index.jsp?ID=1499060698896) says
tracked letters imported into Taiwan are followed on its tracker, and [Taipei Customs](https://web.customs.gov.tw/taipei/singlehtml/3130?cntId=cus2_164078_3130)
sends the recipients of registered parcels from abroad there with the parcel's own number. So
Chunghwa Post is the destination post an item for Taiwan is handed to, except a `U` customs
label, which its tracker cannot read.

## Limitations

The direct path supports international EMS, parcel, registered and tracked-letter S10 items,
and Taiwan-issued FT and FZ express items and UC and UH letter post.
It refuses other postal services, numeric domestic references and proprietary mainland
formats as invalid input before any request; enabled universal providers follow them.
The tracker retains six months of history, and destination posts can withhold scans. Its
notes say thirteen posts, the United States', the United Kingdom's and France's among them,
no longer give online tracking of registered letters.
A return to the sender after an unsuccessful delivery abroad shows only in that scan's follow-up.
Most scans abroad have no instant, so an item that has left Taiwan often has a wall clock as its last update.
ParcelsApp relays a scan as the office and the status in one label, with the follow-up column
after them when it is empty. The status is read by this map and the office becomes the place; a
label with a follow-up in words stays unread, since the follow-up can send the item elsewhere.
No cheap HTTP recognition is declared. Changed image geometry remains a challenge.
OCR can still misread a digit; the server's verification verdict remains authoritative.

## Testing

Set `CHUNGHWA_POST_TRACKING_NUMBER` outside Git and run
`npm run test:carriers:live -- carriers/chunghwa-post`. `CHUNGHWA_POST_UNKNOWN_NUMBER` checks an unknown item.
