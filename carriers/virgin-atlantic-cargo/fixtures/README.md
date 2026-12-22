# Virgin Atlantic Cargo fixtures

- `search.json`: synthetic, in the layout of the order search's reply for the public sample number: the booking that
  holds the waybill, with its reference.
- `booking.json`: synthetic, in the layout of the booking's reply: the waybill, its destination and its milestones, a
  transfer from another airline among them.
- `cancelled.json`: the booking's reply for the public sample number, cut down to the fields the parser reads. The
  portal answers a cancelled booking this way.
