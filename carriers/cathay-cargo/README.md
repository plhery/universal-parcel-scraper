# Cathay Cargo

Cathay Cargo is the air cargo business of Cathay Pacific, based at Hong Kong International Airport, carrying freight on
Cathay Pacific's freighters and passenger flights. Its own Cathay Cargo Terminal handles the goods in Hong Kong and
tracks their air waybills.

## Numbers

Its air waybills are the prefix 160 and eight digits, the last the first seven's remainder by seven. Enter the whole
waybill or its serial. Another carrier's eleven digits can begin with 160 too, so detection only suggests the airline,
and recognition asks the terminal.

## How it works

1. `direct`: `GET https://www.cathaycargoterminal.com/en-us/Shipment-Tracking/AWBPrefix/160/AWBSuffix/<serial>`, the
   terminal's [shipment page](https://www.cathaycargoterminal.com/en-us/Shipment-Tracking). It needs no session, key or
   CAPTCHA.
2. `retry`: the same request once more when the first did not reach the page.

The airline's own Track and Trace page has the whole journey. Its lookup sits behind Akamai and wants an encrypted
request with a nonce that the service gives only to its page, so the adapter does not use it.

"AWB … is not found" is inconclusive: the terminal holds what passes through Hong Kong, not every waybill.

## Notes

- Each milestone has a section headed by its Cargo-IMP code, which [statuses.json](statuses.json) files. The clocks are
  Hong Kong's.
- A flight has a planned and an actual clock. Only the actual one makes an event, so a waybill that has a planned flight
  alone is listed without a history. Goods off a flight are dated by their receipt, which has a column of its own.
- A waybill delivered in parts is delivered once its delivered pieces reach its total, as on
  [Biman's tracker](../biman-bangladesh/README.md).

## Limitations

- The history stops when the goods leave Hong Kong. It is marked partial, so enabled universal providers can complete it.
- Public samples all leave Hong Kong. Arrivals, notices and deliveries there rest on the Cargo-IMP codes and synthetic pages.
- Origin and pieces are not kept. The destination airport gives the country alone, where the country has one clock.

## Testing

Run `npm run test:carriers:live -- carriers/cathay-cargo`. It asks a public sample and an invented waybill. Set
`CATHAY_CARGO_TRACKING_NUMBER` outside the repository for another.
