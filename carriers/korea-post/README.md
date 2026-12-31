# Korea Post

The adapter submits the official English international-mail form through HTTP.
It checks the parcel in the basic-information table before reading the history
table.

Thirteen-digit domestic numbers are read from the official domestic tracking
page with one GET. The adapter checks the number in that page's
basic-information table, then reads the date, time, office link and status label
of each scan. Domestic scans all happen at Korean offices, so their clocks are
read in Korean time, and a delivered last scan gives `delivered_at`. The page's
own "no delivery information" notice is the only not-found answer.

The international portal uses destination-local scan times after handover. The adapter
retains those wall clocks as `local_time` and reverses the portal's oldest-first
sequence without inventing offsets. An item posted in Korea, its number ending in
KR, is at Korean offices until its last scan leaving Korea that comes before any
scan of the post that delivers it, and those scans are dated in Korean time. The
adapter dates them rather than their places because some Korean offices share a
name with a town abroad, and some are written as codes whose letters name another
country: such an office is shown by its town and Korea. An item sent back, "Return to sender", is in
Korea again from its first scan at one of Korea's own offices of exchange, which the portal names in
words where it gives the UPU code of one
abroad. Ship24's copy of these rows is read the same way. `last_update` is the newest scan's instant when it is
one of those, and otherwise stays empty so providers can supply dated history.
The destination is the country of the inward office of exchange the item reached,
by its UPU code, such as US for USJECS. Until then it is the one the posting's
details name ("Transit or Destination country"), except Korea, which stands on
items that left Korea too. The scans at that office keep its country's clock rather than
borrowing Korea's. From an office in Canada on, the scans are on Eastern time wherever they
were made, as Canada Post has given them to other posts since October 2026; earlier ones are
on their own town's clock. 17TRACK labels the scans abroad with
Korea's offset; its copies are read on the destination's clock instead.
Sea mail lists the ship's planned departure and arrival among the scans at their
dates. They are notices: each keeps the stage of the scan before it, and one
dated after the lookup is held back until it is due.
The basic-information table's addressee becomes `receiver_name`. The details
column mixes routing notes with the delivery's result; the adapter reads the
status and facility columns, who took the parcel from a delivery's details
(`signed_by`), and a failed delivery's details, which follow its words in
brackets. An item sent back is delivered to its sender with the recipient's
wording: from "Return to sender" on, the scans are the return's and that delivery
is `returned`, unless the item leaves Korea again. On the domestic page the basic table's addressee and receiver are read
and its sender is not. The status cell goes on with the courier's name and phone
before a delivery, which are read, or with a link to them, which the adapter does not follow, and with who
took the parcel on the delivery: a scan keeps the cell's whole wording. Both basic tables name the mail type
(`service_name`), which is often empty.

Run `npm run test:carriers:live -- carriers/korea-post`.
Set `KOREA_POST_TRACKING_NUMBER` outside the repository for a real international
parcel.

## Limitations

Detection suggests Korea Post for thirteen digits that start with 1 to 6:
domestic parcels start with 6 and registered letters with 1 to 5. Other carriers
share that length, so the number stays a suggestion. Recognition asks Korea Post
about a domestic parcel's number, with the other candidates for a caller in Korea
and as a last resort elsewhere. A registered letter's number is left to callers
who select Korea Post.
