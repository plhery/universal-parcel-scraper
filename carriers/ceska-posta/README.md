# Česká pošta

Tracks Česká pošta items, Balíkovna parcels among them, through the public B2C tracking service
Česká pošta documents on `b2c.cpost.cz`.

## How it works

The adapter sends one `GET` to
`https://b2c.cpost.cz/services/ParcelHistory/getDataAsJson?idParcel={number}&language=en`. No
account, cookie, key or browser is needed. The service answers the same rows as the
[Track & Trace page](https://www.postaonline.cz/trackandtrace), which renders them on the server.
A request that fails to reach the service is sent once more within the budget.

The answer must hold one item that names the whole requested number. An unknown number comes back
with a single "no record" row (`-3`), and only that answer is a missing item. A row saying
Česká pošta does not show the item's type (`-4`), a notice next to real rows, an error object, an
F5 block page, HTTP errors and malformed answers keep their own failure kinds. Recognition uses the
same lookup.

## Numbers

Domestic items carry two letters, ten digits and a letter: `DR` for parcels and Balíkovna
parcels, `BA`, `BB`, `BX` and others for registered and valuable items. Lookups archived from
Track & Trace also show `NB`, `NP` and `NR` items. `ceska-posta-1` claims a `B` or `D` prefix and
those three in that layout; the adapter takes any prefix. Nothing published explains the
trailing letter, so no check is applied. The adapter also takes S10 codes with a valid check
digit, from any country; anything else is invalid without a request.

Detection names Česká pošta for the parcel, EMS, tracked and registered items it issues
(`ceska-posta-own`: C, E, L or R first, `CZ` last, a passing check digit), which its service
answers. The issuer of other S10 codes does not establish who delivers them, so detection keeps
those with the generic postal carrier, and a low-confidence rule makes preflight ask Česká pošta
about them.

Mail from abroad reaches Česká pošta when a caller names it, a provider names it, or a result
gives Czechia as the destination of an S10 item. Its service follows such items under the sending
post's code to delivery.

## Notes

Each row carries a state code, a calendar day without a time, English wording and the office or
depot. The adapter maps the codes; a code the map does not know goes to the shared wording rules.
Text and email alerts to the recipient, and the row with the courier's position at a delivery
attempt, keep the stage of the row before them. A row the service adds to every answer, pointing
to the customer line (`-1`), is dropped.

On an item sent abroad, the delivery code (`91`) comes worded "Handed over to a partner for delivery
abroad": Česká pošta's hand-over to the destination's partner, read as transit.

Rows of one day come oldest first, and the days are not always in order. The adapter sorts them
newest day first and reverses each day's rows, as the tracking page does. Days are kept as local
calendar days.

After a code that sends the item back, its movements are the way back, an exception, and a delivery is the
sender's and reads as returned. The
pickup point is the post office or Balíkovna point named by the row that made the item ready for
collection, while it waits there or once it was collected there, unless the item was sent back.

A row gives the point's name and postcode. Its street comes from the post's directory of offices, partners
and parcel boxes, `b2c.cpost.cz/services/PostOfficeInformation/getDataAsJson?postCode={postcode}`
([office.ts](office.ts)), when the one place it has there bears the row's name. The postcode of a partner or a box
numbers the point and is no address, so its town stands without one. Without that answer the point keeps the row's name
and postcode. The directory's phones and emails are not read.

While an item waits, the same answer says when the point is open. The directory gives the running week from Monday to
Sunday with its holidays and closures written into the days, so they are read as dates up to that Sunday and never as
ordinary weekdays, and a closure up to the day the place opens again.

The office's postcode ends a row's place. The row of a delivery attempt gives the attempt's clock,
which follows its words in brackets, and coordinates that place the recipient, which are not read.
Neither is cash on delivery. The [service's own description](https://b2c.cpost.cz/) says whose the
contact phone is (`telefonTyp`): a courier's (`1`, or `4` for a contracted one) is read, an office's is not. The last day to collect (`ulozeniDo`) stays in the
reply after the item left, so it counts only while it waits.

An international item's answer names the country it goes to (`zemeUrceni`) from its posting on, so
that country's post can be asked for the rest. A domestic item's leaves it empty.

## Limitations

The service keeps an item's history for a limited time, after which the item answers like an
unknown number. Some item types answer that Česká pošta does not show them. The answer has a
type code but not the service name the tracking page shows. The service describes its expected delivery
as a day and the hours from and to, but no answer seen fills them: a day or hours in another form than
the answer's other days, or than `HH:mm`, are named as an unread estimate.

## Links

Track & Trace opens an item at `postaonline.cz/trackandtrace/-/zasilka/{number}`. Its search form
sends numbers as `parcelNumbers` to `/trackandtrace/-/zasilka/cislo`, and both are read with or
without a language segment such as `/en`.

## Live test

Set `CESKA_POSTA_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/ceska-posta/adapter.live.test.ts`.
Optionally set `CESKA_POSTA_UNKNOWN_NUMBER` to check a number without a record.
