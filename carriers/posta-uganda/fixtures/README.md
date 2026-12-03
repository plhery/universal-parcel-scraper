# Fixtures

The files follow the reply of e-Posta's `PUT /mail/tracking/{number}`: `{ error, message, data,
status }`, `data` holding the mail item, or a list of them, with its `mailGroup` and its `details`
(each a `status`, `description` and `createdAt`).

`not-found.json` is the lookup's live reply, with HTTP 404, for a public Royal Mail sample from
[Reddit](https://www.reddit.com/r/royalmail/comments/1w25nnx/if_you_experienced_this_please_reply/),
an item that never went to Uganda.

No public Posta Uganda number is known, so the rest are synthetic, in the layout the Mail Tracking
page's script reads: `delivered.json` (registered mail through bagging to collection and delivery,
on instants with offsets, with a repeated scan and a row without a status), `pickup.json` (a list of
one parcel, on clocks that name no zone) and `ordinary.json` (ordinary mail, which the page does not
track). Their item codes, offices, descriptions and dates are invented.
