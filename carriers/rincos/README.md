# Rincos

Rincos cross-border parcels are read from its anonymous rendered tracker. Select Rincos
explicitly or use its tracking link; the shared numeric shape has no detection rule.

## How it works

1. `direct`: one GET of the [Rincos result page](https://www.rincos.asia/out/TraceInfo_kr.do)
   with `SCGBN=20` and the whole number in `P_VAL`. Its `frm` form and `goSearch` builder
   submit the same fields. No session, login or browser is needed.
2. `retry`: one further read after a network failure, inside the same lookup budget.

The printed Rincos shipment number must match the whole requested number. Both origin and
collapsed destination histories are retained, along with a recognized delivery partner and
its number: Sagawa in Japan, FedEx, GOFO in the US by its own `GFUS` waybill, and Colis Privé in
France. There the page names the forwarder, B2C Europe, beside Colis Privé's own number, two letters
and ten digits, so the partner is Colis Privé when the history holds its sentences. Colis Privé opens
that number only with the recipient's postcode, which Rincos does not give. The shipper and
the consignee are the result's `sender_name` and `receiver_name`, and an origin row's remark follows its words in brackets. So does the
sentence some couriers abroad put in the Location column. When Colis Privé's sentence tells a round, a delivery, a
missed delivery or the way back, it gives the stage, whatever label Rincos files it under. Order and print details are omitted.

Origin and destination rows keep their local wall clocks and the portal's order within each
leg, and an offset if the carrier supplies one. The rows of the forwarder that flies the parcel,
known by a place in three parts (`CHICAGO, ILLINOIS, US`), are in Korean time wherever they are:
another tracker gives the same landing, clearance and hand-over exactly fifteen hours earlier, in
Chicago's time. The courier's rows after them (`Melrose Park, IL`) are in local time. In France
that courier is Colis Privé, whose rows give a sentence and no place: they are on Paris's clock.

## Limitations

The tracker answers by Rincos's own number alone: the last mile's number leads to that carrier's part
of the journey, and not back to Rincos's.

The no-information notice does not distinguish an unknown number from expired history, so
it is inconclusive. Empty pages, changed layouts and blocked responses remain failures. A
current status without its corresponding milestone is marked as partial history.

## Testing

`npm run test:carriers:live -- carriers/rincos`, with `RINCOS_TRACKING_NUMBER` and optionally
`RINCOS_UNKNOWN_NUMBER` set outside the repository. These tests call Rincos directly.
