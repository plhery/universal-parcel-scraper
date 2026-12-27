# OnTrac

Tracks OnTrac and LaserShip parcels through the JSON endpoint used by the official website.
LaserShip merged into OnTrac, so a provider that names LaserShip names OnTrac.

## How it works

One anonymous GET returns packages and scans. Exactly one returned tracking identifier must
match the request. The tracking route answers a number it does not hold with a 404 problem
titled "Not Found", which is not-found; a route that no longer exists answers an empty 404,
and that or any other missing-resource reply remains inconclusive. An empty or mismatched
package list is inconclusive or a schema failure.

When the user picks OnTrac, or opens an OnTrac link carrying one, a shipper's `AD`
reference is sent too. The endpoint resolves it to the parcel without repeating it, so the
reply must hold one parcel with an OnTrac or LaserShip number, which becomes
`canonical_tracking_number`; several parcels stay inconclusive. Detection does not point
these references to OnTrac, since they are the shipper's.

The `C` and `D` number families are offered only when the last digit matches UPS's `1Z`
check, with C counted as 4 and D as 5. Numbers starting `C1` or `D10`, the ranges OnTrac's
own tracker shows, select OnTrac. Other senders print `C` numbers of the same length, and
about one in ten of any such numbers passes the check, so the rest stay suggestions. SHEIN's
package numbers, `C`, the order date and eight digits, are left out: the shop prints them, and
OnTrac's tracker shows no number starting `C2`. LaserShip's `L` numbers, a second letter and
eight digits, are suggestions too: TNT Italy's waybills and shops' own references print the same
shape, and in a message only a tracking label, or OnTrac's name used as one, introduces one. HTTP
recognition requires matching shipment scans; an unavailable tracking resource remains a
failed probe.

## Notes

The endpoint's newest-first order is preserved, including scans without offsets. Valid
offset-less clocks remain local wall times; invalid dates retain their text on an undated event. Incomplete
scan rows fail the lookup so older progress cannot appear current. Each
scan uses its own regional status code, staged by the words of the
[code list](https://www.ontrac.com/wp-content/themes/ontrac/assets/data/statusCodes.json) the
website loads. A code whose words name no milestone or contradict each other, such as RTNG,
"Scheduled for return to sender" and "was returned", has no stage; unfamiliar codes keep their
wording for review. A parcel the tracking page heads "Held", "Return Pending", "Returned" or
"Undeliverable" instead of "Arriving" has no expected delivery, though the reply still gives a day.
The parser reads short scan descriptions with their city, state and ZIP code, the weight, the
service, the parcel's sides in OnTrac's unit, the recipient's name, address and country, the
destination, and the proof-of-delivery text as the signer of a delivered parcel. Most replies give the city, state and ZIP
code of the address alone. A stopped parcel's `waiting_reason` is the longer sentence of its newest
scan, which the tracking page puts under its headline. References and proof-of-delivery images are excluded. The hold code asking the recipient for address details or
instructions is an exception; a delivery stopped for missing address details is a failed
attempt. NFRP, an order transferred to another carrier, is in transit although OnTrac's page
calls it delivered: the reply does not name the carrier that delivers it. Delays and misroutes,
which the code list files as exceptions with the status in transit, are in transit: the parcel
moves on with a new date.

## Testing

`npm run test:carriers:live -- carriers/ontrac`. Set
`ONTRAC_TRACKING_NUMBER` to check history for an authorized real parcel.
