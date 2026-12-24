# Blue Dart

Tracks domestic waybills through the official server-rendered third-party tracking page.
Detection offers an 11-digit waybill only when the first ten digits, divided by seven,
leave the last digit. Aramex numbers pass the same check, so the shape stays shared, and
recognition asks Blue Dart beside the other carriers only when the lookup's country is India:
GLS and Mainfreight print eleven digits elsewhere, where Blue Dart is asked once the others have
all missed the number.

## How it works

One anonymous GET returns the shipment summary and scan table. The returned waybill must
match the requested number. The main tracking form uses a CAPTCHA; this read-only result
page needs no session or challenge token.

The site's load balancer can send most requests to members that answer every page with an
empty 200 and then close the connection, or with a 404, for any number, while another member
answers in full. A lookup asks again while its budget allows, and empty or missing pages to the
end stay inconclusive; only 404s alone, four in a row, mean the endpoint is gone. The tracker
sends the balancer's member cookie from the last full answer with the next lookups, which keeps
them on the member that answers, until it fails too.

## Notes

Only scan-table rows become events, in the portal's newest-first order. The summary's status gives
the parcel's state, unless it repeats an older row, as a network delay does once the hub's arrival
scan follows: the newest row then does, when its wording is known. A summary that cuts a row's
last word is that row's. Domestic scans use
India time; unresolved date labels stay separate from timestamps. Unknown wording keeps
its text without inheriting the shipment's current status. An unresolved date retains
its valid clock without creating an instant. The page's expected day is the estimate, and its
"In Transit Await Delivery Information" says less than the newest scan, which speaks for the parcel.

A shipment sent back goes on under a new waybill, whose block the page adds under the old one's and
once more by itself. Its scans follow the old waybill's as the way back: movements are the return
under way, and its delivery is the return, not the recipient's. A new waybill without a return
continues the journey as it is. Any other second shipment on the page is a schema failure.

The summary's recipient is who took a delivered shipment (`signed_by`), or who the page names
for one on its way, and its `To` is the town the shipment goes to: the new waybill's for one sent
elsewhere, the recipient's for one sent back. Its days and clock of pickup and delivery repeat
scans. Reference-number rows, feedback forms and page scripts are excluded.

The no-information panel exists hidden in successful pages too. Only its server-provided
activation marker makes a missing summary a confirmed negative.

## Limitations

Blue Dart's help page gives its waybills 8 to 11 digits. The examples it prints and every shipment
known here have eleven, and shorter runs of digits belong to many other carriers, so detection and
the adapter take eleven only.

Reference-number searches and international partner histories are outside this adapter's scope.
A partner that names Blue Dart hands over only an eleven-digit waybill; the adapter refuses
any other reference before a request.

## Testing

`npm run test:carriers:live -- carriers/blue-dart`. Set
`BLUE_DART_TRACKING_NUMBER` to check an authorized real shipment.
