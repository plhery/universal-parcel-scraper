# epaka.pl

epaka.pl order numbers and waybills are tracked on its public tracking page, and waybills on its public API when the
page does not answer.

epaka.pl, from Łuków, books shipments with partner couriers for businesses and private senders, runs its own drop-off
points and sells its own economy service.

## Numbers

epaka's order number is eight bare digits, a length many carriers share, so there is no rule. A parcel's waybill is its
courier's own number, which that courier's rules read.

## How it works

`GET www.epaka.pl/sledzenie-przesylek/<number>` answers the page rendered on the server, for an order number and for a
waybill booked through epaka. The page holds a form that repeats the number, with the courier's key in its action, the
courier's waybill, and a table of scans with the courier's wording and, for some, the depot. A lookup that fails to
reach the page or hangs gets one more try.

- The form must repeat the number asked. Another number is inconclusive.
- The notice "Nie udało się odnaleźć przesyłki o podanym numerze" ("the parcel could not be found") is not found.
- A page with a waybill and no scan has no history yet, and names the courier.
- After some lookups from one address the page answers its form with a reCAPTCHA ("Musisz potwierdzić, że nie jesteś
  robotem", "you must confirm that you are not a robot"). That is a challenge, and the adapter does not solve it.

When the page is blocked or out of reach, a waybill is asked of epaka's REST API, documented at `api.epaka.pl`, which
has a tracking call without sign-in: `GET api.epaka.pl/v1/tracking?labelNumber=`, with the JSON content type it
requires. It gives the scans' time, code and status text and the courier, and no depot. Its 404 "Nie znaleziono
trackingu." ("tracking not found") is inconclusive: it also answers it for DHL waybills the page shows with their
scans. It does not look up order numbers, so those are asked of the page alone.

## Notes

- epaka relays each courier's own wording, in Polish for the Polish ones. Its status map lists what epaka's page showed
  and then asks the maps of DPD Poland, FedEx Poland, DHL eCommerce Poland and Ambro Express, and the DHL Parcel words
  Pointpack lists. The shared rules read the English wording.
- The courier is the delivery partner, by the key in the page's form or by the API's courier id, else its name. An
  order's result gives the waybill as the partner's number. epaka's economy and drop-off services name no partner.
- Times are kept as wall clocks. The API writes Warsaw's offset after every scan's time, a FedEx scan in Bulgaria
  included, where the page shows the same digits, so its offset is dropped.
- The page writes some depots twice, "SOFIA SOFIA": one is kept.

## Links

`/sledzenie-przesylek/` followed by the number opens its history, also with a courier's key between the two. The link
rule reads the number from both.

## Testing

Run `npm run test:carriers:live -- carriers/epaka`. Set `EPAKA_TRACKING_NUMBER` for another found number and
`EPAKA_UNKNOWN_NUMBER` for another unknown one.
