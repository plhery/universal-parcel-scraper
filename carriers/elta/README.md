# ELTA Hellenic Post

Tracks ELTA Hellenic Post items, ELTA Courier parcels among them, through the anonymous service
behind ELTA's own tracking page.

## How it works

ELTA's [tracking page](https://www.elta.gr/track) posts the codes it looks up as a form, `code[]`
and a language, to `https://www.elta.gr/trackApi`. The adapter sends that one request for one
code and asks for English (`in_lang=2`). No account, cookie, key or browser is needed. A request
that fails to reach ELTA is sent once more within the budget.

The reply must name the whole requested code. A code without history comes back with the notice
"No Tracking History", and one ELTA lists before its first scan with empty slots alone, which is
not a missing item. Another notice, an empty reply, a block page, HTTP errors and malformed
replies keep their own failure kinds. Recognition uses the same lookup.

A courier voucher can have scans on ELTA Courier's tracker days before ELTA's has any, so a code
ELTA has no history or no scan for is asked there next (`courier`), with the rest of the budget. Its search
page posts `number` to `https://www.elta-courier.gr/track.php`, which answers JSON for each
voucher: status 1 with its scans, 2 with a notice, and otherwise "wrong number", which the page
shows as no entry for the number. Only "wrong number" there, after ELTA's "No Tracking History",
is a missing item.

ELTA Courier is now part of ELTA, and ELTA's tracker answers its parcels from the same records as
ELTA Courier's own tracker on `www.elta-courier.gr`.

## Numbers

ELTA's tracker asks for the item code, which it describes as two Latin letters, nine digits and
two Latin letters, the UPU S10 layout. ELTA Courier's tracker says most of its shipments use the
same layout, and ELTA's adds that some items from Germany carry a twelve-digit code instead. The
adapter takes S10 codes with a valid check digit, from any country, and twelve-digit codes;
anything else is invalid without a request.

Detection names ELTA for the items it issues with a passing check digit, `GR` last and any first
letter but `U`: its tracker answers its parcel, EMS, registered and tracked series alike. An
unregistered `U` item can be missing from it, so those codes stay with the generic postal carrier,
as the issuer of an S10 code does not establish who delivers it, and a low-confidence rule makes
preflight ask ELTA about them. Twelve digits fit several carriers, so no rule claims them.

Mail from abroad reaches ELTA when a caller names it, a provider names it, or a result gives Greece
as the destination of an S10 item. Its tracker follows such items under the sending post's code to
delivery.

## Notes

Scans carry English wording and no code. The adapter maps the wording; "Arrival in" is followed
by the station's name, so it is read by its opening words. Wording the map does not know goes to
the shared wording rules. "Item deposited at ELTA" is the sender handing the item in at a post
office, so the map reads it as accepted where the shared rules would read a delivery. A text
message to the recipient keeps the stage of the scan before it.

Scan clocks are wall times without an offset. ELTA's own stations are on Athens' clock. The rows
ELTA takes from the postal union's network are on UTC+3 all year, Athens' summer offset: those
without a station, the sender's label aside, and the airport's arrival and dispatch abroad. In
winter a destination post's arrival is written three hours ahead of UTC, neither on Athens' clock
nor on the destination's, so the adapter dates those rows on UTC+3 and keeps their wall clock. A
reading that would put a row after the reply is left as a wall time. The arrival in the destination
country can name that country as its station, which gives the item's destination; ELTA Courier's
tracker names it in Greek, which is not read.

The pickup point is the station, a post office or a courier agency, named by the scan that made
the item ready for collection, while it waits there or once it was collected there.

## Limitations

The tracker keeps an item's history for a limited time, after which the item answers like an
unknown code. The twelve-digit codes have not been seen with live history.

ELTA Courier's tracker answers in Greek only, with the date and time apart (`05-03-2026`,
`09:15`), read as ELTA's are. It shows the voucher's first scans, which ELTA's
tracker leaves out, and leaves out the attempted-delivery notices ELTA's tracker shows, so it is
read only when ELTA has no scan. Greek wording the map does not know goes to the shared rules.

## Links

ELTA's home page sends a code to `www.elta.gr/track?code={number}` (`/en/track` in English), and
the tracker looks up the code it finds in the address. ELTA Courier's search form sends the number
as `br` to `www.elta-courier.gr/search`. Lookups archived from ELTA's former site carry the code as
`qc` on `/el-gr/tabid/93/`, the Greek-named tracking page and `/en-us/personal/tracktrace.aspx`,
or in the path of `/Personal/TrackTrace/tabid/93/qc/{number}/`.

## Live test

Set `ELTA_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/elta/adapter.live.test.ts`.
Optionally set `ELTA_UNKNOWN_NUMBER` to check a code without history.
