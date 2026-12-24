# Landmark Global

Tracks individual LTN references through the official anonymous portal,
including the portal's canonical identity for references ending in N1. When the
user picks Landmark, or opens a Landmark link carrying one, it also takes the merchant
references the portal finds. IMX France, which sold as IMX Postal, belongs to Landmark Global
and its tracker now sends visitors to Landmark's, so those names count as Landmark's. FDM
Logistics (Freight Distribution Management) became Landmark Global – Australia, so its names
count as Landmark's too. Its former tracker still answers, but no public number shows that
Landmark's page knows FDM's references, so links to it are not read.

## How it works

One bounded GET retrieves the complete server-rendered event table. The canonical parcel
identity must match. A merchant reference must be the parcel's order or package reference,
or its delivery partner's number, which other carriers hand over, and the parcel's LTN
becomes `canonical_tracking_number`. It needs at least eight
letters and digits, one of them a digit: the page searches every merchant, so a shorter
value could be another merchant's order reference. Detection leaves merchant references out, since nothing in
them is Landmark's own. The latest summary must agree with the first scan: its clock
always, its wording when it shows one. Before the first scan has wording, and once a parcel
is sent back, the summary shows only the stage or a link to the return's own tracking.
Multi-parcel pages are rejected. An exact absence message is accepted only when
the requested reference is retained in the page's search field, and only an LTN's
absence is final. A merchant reference reaches the adapter upper-cased and without
the spaces, dots and hyphens the user may have written. The page found a reference
in lower case as well, but found no parcel by an order reference holding a hyphen,
as printed or without it, so a merchant reference's absence stays inconclusive. It carries the
reason `portal_not_found`, so a consumer can tell Landmark's answer from an outage.

## Notes

The page writes every scan's clock in US Central time, wherever the scan was, and
names its offset beside it, CDT or CST. A clock becomes an instant only when that
name is the offset Chicago keeps at that clock, which also tells the repeated autumn
hour apart. Otherwise it stays a local clock, which the host archives while it asks
providers for dated progress. The export from the office of exchange and the destination post's
round ("Item in delivery") are the exception: the postal network relays them on its wall clock, which
the page labels Central although it is not (each was shown hours before that clock came in
Chicago), so they always stay local clocks. The single current offset the page's script applies to
every scan is not used. Scans keep the provider's order. The catalog's
`tracking.pageClock` tells a consumer to read a scan's day on its place's clock instead.

The row of a parcel put on a pallet for the crossing names the pallet in brackets, which are left out.

The page relays the delivery partner's scans in the partner's own wording, SpeedX's in Landmark's
own words, each at the second of SpeedX's scan. Landmark's wording sets
the stage first, then the shared rules, for the parcel as for each scan. The event list of
Landmark's Track API
([copy](https://github.com/karrioapi/karrio/tree/main/modules/connectors/landmark/vendor)) settles
that a return received is at Landmark's facility, not yet with the sender. A summary that reads
"Returned" and links to the return's tracking makes the parcel returned, since its own history
stops before the return. The return's reference is not read.

The delivery partner's reference is its tracking link's text, kept when unambiguous. Without a
link, it is the number written after the name of a partner the catalog knows. The
partner's name names the carrier unless its link is on another carrier's site; when the name
is not a catalog name, the link alone names it. Amazon Shipping's link is on the site the catalog
gives Amazon Logistics, and there the name decides. "Bpack" is bpost's parcel service. A generic "Postal Carrier"
names none: its number is an international postal item that the destination's post
delivers. The ship-to place, a town and a country, is the recipient's address. A delivery keeps
its words, which say where the parcel was left. Order references, package references and
payment actions are excluded.
Deposit permission alone does not establish delivery; only a completion scan does.

## Numbers

LTN and eight or nine digits, with `N1` or without, selects Landmark Global. A `U` barcode
that bpost issues for customs, `U`, a letter, nine digits and `BE`, is a suggestion: bpost
does not track it, and the parcels the app tracked under one were Landmark's, which its
tracker found by their LTN. So a low rule with the S10 check offers Landmark beside
Chronopost's rule for any S10 code, and recognition asks Landmark's tracker. Landmark's
tracker does not find the one public barcode, in bpost's corpus, so the corpus also holds a
synthetic one.

## Live test

Set `LANDMARK_GLOBAL_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/landmark-global/adapter.live.test.ts`.
Optionally set `LANDMARK_GLOBAL_UNKNOWN_NUMBER` to check explicit absence.
Set `LANDMARK_GLOBAL_ALIAS_NUMBER` to check an N1 reference against its canonical parcel.
