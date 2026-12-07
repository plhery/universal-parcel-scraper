# ANNTO fixtures

- `found.json` is synthetic, in the layout the order page's script draws: two related orders, the first with two
  waybills, the second with rows of its own. It holds map positions the reader never keeps and a repeated row.
- `public-order.json` is the waybill query's live answer for the customer order number Kuaidi100's ANNTO page
  gives: one order with one YTO waybill, collected.
- `not-found.json` is the waybill query's live answer for an invented number.
- `captcha-*.jpg` are pictures the waybill query served, named by the letters they show.
