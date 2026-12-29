# Budbee

Tracks a parcel by its number alone: its state, the shop, the locker and what times Budbee gives. The
link in Budbee's own message, on `track.budbee.com` or `tracking.budbee.com`, is an optional
tracking-URL input whose code opens the history too. No email address, phone number or account is
submitted.

Budbee and Instabox both belong to Instabee Group but keep separate trackers.

## Numbers

Archived Budbee tracker addresses carry thirteen digits or twelve letters and digits. Both
layouts are printed by other carriers too, so no rule claims them. `HM` and nine digits is H&M's own
parcel number, which Budbee does not know.

## Retrieval

The adapter makes the tracker page's own requests to `tracking.budbee.com/api`:

- `/v3/orders/{id}/meta` tells a locker order (`BOX`) from a door delivery (`DELIVERY`);
- `/box/{id}` gives a locker order's state, and `/box/{id}/checkpoints` its history;
- `/v3/orders/{id}` gives a door delivery's state and the messages beside it.

Budbee answers `/box/{id}` to anyone who has the ID, with the recipient's name, contact and address
behind asterisks, and that answer is the parcel's state. A link's code goes in the `Authorization`
header, as it is in the link. Once Budbee says it took the code (`authorized`), the history is asked; a
code it refuses leaves the number's own answer.

The two kinds share state names and not their meaning: `Delivered` is a parcel waiting in its
locker, and at the door one its recipient has. The status map keys them `BOX/…` and `DELIVERY/…`.

A locker history that cannot be read leaves the order's current state (`summary`). A door delivery
states where it stands and no earlier scan. Its messages are free text and carry no stage, but for the
shop's notice and Budbee's "We have received your parcel from …", whose words are known. The state is
still `NotStarted` once Budbee has the parcel, under an older date, so that receipt dates it; without
one the pickup from the shop has no date.

A locker order's `deliveredAt` does not say whether it is when the locker got the parcel or when the
recipient took it. It dates the state and is not given as the delivery time, which a history tells.

The recipient's name, contact and home address are never kept, even where Budbee shows them. A
history row or message that names them, or holds a code, a postcode, an email address or a phone
number, is left out. While the recipient is hidden, one that names them cannot be told: of a door
delivery's messages only those in known words are then kept, the receipt when it names the order's own
shop. Locker and door codes, the parcel's PIN
and identity checks are left out too. An error about an unknown reply names its fields, never their
values, and request diagnostics are dropped because they can hold the link's code.

## Limitations

No reply to an accepted link has been seen: a locker's history and what a door delivery then adds are as
the tracker's script reads them. A door delivery Budbee refuses under its
number alone ends as `input_required` for the link.

Budbee's messages carry a `bdb.ee` short link and shops' emails a `budbee.com/s/` one. Neither names
the parcel, so they are not a tracking-URL input. The [shop link reader](../../core/shopLinks)
follows the redirect and gives the parcel with the complete link, when that is where it leads. It
leaves out the short link's query, since Budbee refuses one with a shop's own `utm_source`.

## Links

The library reads the number from `/{language}/{number}`, with or without `/verify`, and from the
`verifyTrackingId` parameter on both hosts. A link without a code names the parcel, and
its page asks for the recipient's email address or phone number, so there is no tracking-page template.

## Testing

`npm run test:carriers:live -- carriers/budbee/adapter.live.test.ts` reads an archived tracker
address's parcel. Set `BUDBEE_TRACKING_NUMBER`, and `BUDBEE_TRACKING_URL` for the history, outside the
repository to read another.
