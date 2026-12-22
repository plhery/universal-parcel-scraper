# Virgin Atlantic Cargo

Virgin Atlantic Cargo shipments are tracked on its myVS portal.

Virgin Atlantic Cargo is the cargo service of Virgin Atlantic, the British airline based at London Heathrow, carrying
freight on its flights.

## Numbers

Its air waybills are the prefix 932 and eight digits, the last the first seven's remainder by seven. Enter the whole
waybill or its serial. Another carrier's eleven digits can begin with 932 too, so detection only suggests the airline,
and recognition asks its portal.

## How it works

myVS (`https://myvs.virginatlanticcargo.com/app/offerandorder/`) is Accelya's Offer and Order portal, the one
[SWISS WorldCargo](../swiss-worldcargo/README.md) runs, so the adapter is SWISS's with Virgin Atlantic's site, tenant
(`VS`), prefix and status table. That README describes the requests and how each answer is read.

## Notes

- A cancelled booking stays in the portal without milestones: the waybill is known and has no history.
- The status table takes its wording from Virgin Atlantic Cargo's guides to tracking and to milestone notifications,
  which list the codes it uses. The reply's own wording comes first.
- The bookings behind the public sample numbers are cancelled, so the milestones in the tests are synthetic, in the
  layout SWISS's copy uses.

## Limitations

- Pieces, weights, the flight schedule and delay notes are not kept.
- A booking's reply names the agent with its address, e-mail and phone. They are the agent's, not the recipient's, and
  are not kept.

## Testing

Run `npm run test:carriers:live -- carriers/virgin-atlantic-cargo`. It asks the public sample number and an invented
one. Set `VIRGIN_ATLANTIC_CARGO_TRACKING_NUMBER` outside the repository for a waybill that has flown.
