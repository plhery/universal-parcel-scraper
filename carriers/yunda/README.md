# Yunda Express

Tracks Chinese domestic waybills through the official consumer website.

## How it works

A request-scoped anonymous session fetches the verification type and slider images,
then submits one lookup. The adapter matches the transparent piece outline to the
white gap only when the match is strong and unambiguous. Backend acceptance is
required. An uncertain match refreshes the verification type and image once in
the same session, within the original deadline. Changed image layouts stop the lookup.

## Notes

17TRACK files Yunda Express waybills under its "uda International" (韵达国际) entry,
so that name is an alias; its "Yunda Express" entry is Yunda's freight network.

Recognition asks Yunda about fifteen-digit waybills only: first when the lookup comes from
China. From elsewhere it asks once the other carriers have missed the number, and only about
one from 3 or 4 unless a provider names Yunda: the waybills in use start there, and the other
runs of fifteen digits are other networks'. Its only thirteen-digit sample is an open-source example.
Fifteen digits from 434, 435 or 465 list Yunda first among the suggestions (`yunda-2`): the
parcels seen moving under those prefixes are Yunda's. BRT and Ozon print fifteen digits too, so
the rule suggests and does not decide.
Recognition gives Yunda six seconds, while the other carriers asked with it keep the caller's
budget: the slider check takes three requests to China and a solve, which a three-second batch
cuts short on most numbers.

Domestic scan clocks use China time. Provider order is preserved across missing or
invalid clocks, which remain unresolved. Exact scan status labels drive the current
state. Movement on the way back is an exception until a sender delivery is confirmed: a signature by the
sender, or the label 退回签收, sent back and signed for, under which the station's sentence is a collection's.

A scan shows its short status wording, placed at the bracketed city. Yunda labels every move 运输中, in
transit, so a move shows what its sentence tells instead: the arrival at a sorting center or a branch
with its name, the departure with the next site, or the vehicle between the two. The wordings are the
texts of the scan templates, so readers of other languages read them in theirs. The sentence, which can
name the courier and their phone, who signed and where the parcel waits, is kept whole in
`original_description`, without a pickup code, which is `pickup_code` while the parcel waits. The
station or locker that sentence names, with its address, is `pickup_point` while the parcel waits
there and once it is collected, with the hours a station writes after its name while it waits; a courier taking the parcel out again or a move ends the wait. The newest
sentence that names a courier after 快递员 gives `courier_name` and `courier_phone`; the phones of the
station, the branch and complaints beside it are not theirs. A new round or a move drops the courier of
the one before, and the round back to the sender names none. The person a
delivery's sentence names after 签收人, or after 已投递，收件人：, is `signed_by`, and the order's
recipient address and city are `receiver_address`.
The sender, the recipient's phone, signature images and unlabelled weights are not read.

The reply names no country. Domestic waybills go to addresses in mainland China, which is the destination
except on a return, or where the address or a scan is outside it ([homeDestination.ts](../../places/homeDestination.ts)).

## Limitations

Anonymous queries expose a partial history; the website requires login for the full
timeline. A booked waybill not scanned yet comes as an order with blank fields and no
history. It is reported as `listed`, and recognition takes it for Yunda's. A reply whose
order and history maps are both empty is Yunda's answer that it shows nothing under the
number, reported with the reason `portal_not_found`: an unknown number gets it, and so does
a waybill not booked yet or whose history has expired, so recognition keeps it inconclusive.
Other empty replies are inconclusive as well. International shipments and Yunda freight
use separate flows. Other verification types and a second ambiguous image remain
challenge failures. Backend refusals are not retried.

## Testing

Set `YUNDA_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/yunda/adapter.live.test.ts`.
