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
scan follows: the newest row then does, when its wording is known. Domestic scans use
India time; unresolved date labels stay separate from timestamps. Unknown wording keeps
its text without inheriting the shipment's current status. An unresolved date retains
its valid clock without creating an instant. The summary's recipient is who took
a delivered shipment (`signed_by`). Reference-number rows, feedback forms and page scripts are excluded.

The no-information panel exists hidden in successful pages too. Only its server-provided
activation marker makes a missing summary a confirmed negative.

## Limitations

Reference-number searches and international partner histories are outside this adapter's scope.
A partner that names Blue Dart hands over only an eleven-digit waybill; the adapter refuses
any other reference before a request.

## Testing

`npm run test:carriers:live -- carriers/blue-dart`. Set
`BLUE_DART_TRACKING_NUMBER` to check an authorized real shipment.
