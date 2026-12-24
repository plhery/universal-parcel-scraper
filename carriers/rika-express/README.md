# RIKA Express-Mail

RIKA Express-Mail (RIKA LLP) is a licensed express courier in Astana, Kazakhstan, with offices in
Astana and Almaty. It delivers across Kazakhstan and sends documents and parcels to the CIS and
worldwide. Its site is rika.kz, whose tracking page frames RIKA's tracker on MeaSoft, the courier
software RIKA runs on.

## How it works

1. `direct`: one `POST https://home.courierexe.ru/api/` with
   `<tracking><extra>350</extra><orderno>{number}</orderno></tracking>`: MeaSoft's tracking request for
   visitors without an account, under the tenant code RIKA's tracking page names. It needs no account,
   cookie, key or CAPTCHA.
2. `retry`: one more request when the first fails to reach the API or hangs. The first gets half of
   the budget.

## Notes

- MeaSoft's API documentation gives the reply: `<tracking>` holding the latest order under the
  number, with its current status and, on MeaSoft's larger plans, its status history. An unknown
  number leaves `<tracking>` empty: only that is not found. An `<error>`, an order naming another
  number and several orders are inconclusive.
- The order must name the number asked as its number, barcode or waybill.
- Each scan is a MeaSoft status code with its Russian title, the branch that set it and that
  branch's wall clock. The codes take the stages of [Exline's MeaSoft map](../exline-kz/status.ts);
  another code goes to the shared wording rules. The order's current status sets the stage, as
  MeaSoft keeps it; a status that moves nothing leaves the newest staged scan's. Without a history,
  the current status is the one scan.
- The clocks name no zone and RIKA delivers beyond Kazakhstan, so each scan keeps its wall clock in
  `local_time`. Scans come newest first; of two in the same second, the one MeaSoft recorded later
  comes first.
- The receiver's planned day is the delivery estimate until the order is delivered or returned.
- The receiver's postcode and town, their instruction, who took the parcel and the weight are read. The
  courier's name and phone are read once the parcel has been on its round: before it, they may be the
  collecting courier's.
- Not kept: a scan's `message`, the branch a transfer goes to; the sender's town, the time window, the
  courier's position, prices, contents, piece count and the delivery's day and time.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout of MeaSoft's documentation.
  The live check covers the request and its not-found answer.
- MeaSoft allows 30 tracking requests a minute from one address and blocks an address that exceeds
  its limits for up to three hours.
- No clock with an offset or proof of delivery.

## Numbers

Public examples are thirteen digits. Thirteen bare digits fit many carriers' numbers, so there is no
rule and detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name. The adapter takes 4 to 40 letters, digits and hyphens, in the case typed.

## Links

`home.courierexe.ru/350/tracking?orderno=<number>&submit=1&singlebutton=submit` opens one order.
The page searches the number only when the request carries its button's field, and draws its answer
on the server; without that field it just fills the number in. MeaSoft hosts many carriers there, so
only RIKA's tenant path is read. The tracking page on rika.kz takes no number.

## Testing

Set `RIKA_EXPRESS_TRACKING_NUMBER` outside the repository for a found order and run
`npm run test:carriers:live -- carriers/rika-express`. The not-found check asks an invented number,
or `RIKA_EXPRESS_UNKNOWN_NUMBER` when set.
