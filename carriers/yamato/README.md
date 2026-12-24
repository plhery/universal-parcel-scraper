# Yamato Transport

Tracks domestic Japanese shipments through the public Japanese tracking form.
One HTTP form submission returns the shipment summary and scan list. The detail
heading must identify the requested number; an input echo is insufficient.
After return dispatch, subsequent scans belong to the return to the sender: an exception
until it has the parcel. The summary's planned day (お届け予定日時), with its slot when it
names one, is the expected delivery until the parcel arrives or is sent back, unless the day
has passed, or its round missed and no other was booked; past its hours the slot is its day alone.
It has no year, so it is the day nearest the read.
The day or slot somebody asked for (お届け希望日時) stands beside it and is no promise, so it is not read.
A delivery into the recipient's delivery box (宅配ボックス) says so in `delivery_note`.
A label that starts with 持戻 is a parcel brought back undelivered, whatever reason
its brackets give.
Detection offers a 12-digit number only when the first eleven digits, divided by
seven, leave the last digit. Japan Post and Sagawa print numbers with the same check
digit, so recognition asks Yamato beside the other carriers only for parcels looked up
from Japan, and for others once they have all missed the number. Its scan dates
usually lack a year, so a recognized parcel's activity keeps no instant.

The external link goes through Yamato's own redirect (`jizen.kuronekoyamato.co.jp`), which posts the
number to the form: the form itself reads none from its address.

The page answers 伝票番号未登録 or 伝票番号誤り for a number it does not hold: not found.
問い合わせ対象外 marks a number of a service the page does not track, such as
クロネコゆうメール. Its range is Yamato's, but that says nothing about a parcel, so the
lookup is inconclusive with the reason `unsupported_service`.

## Limitations

The portal usually omits the year from scan dates and delivery estimates. The
newest scan is read in the latest year that keeps it no later than the day after
the read, and each older scan no later than a day after the scan that follows it,
so a history across New Year keeps its order. Scan dates are on Japan's clock, and
the page's text stays in `provider_time_text`. A shipper's instruction (出荷指示) is
dated by its day alone, so it keeps only that day. The summary still
reports the carrier's current state, and its product name (宅急便, ネコポス) becomes
`service_name`. International TA-Q-BIN uses a separate portal. Each office's name links to its own
page, with its address and telephone, which the adapter does not ask.

## Live test

Set `YAMATO_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/yamato/adapter.live.test.ts`.
