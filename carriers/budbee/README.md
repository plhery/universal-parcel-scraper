# Budbee

Tracks a parcel through the link in Budbee's own message, on `track.budbee.com` or
`tracking.budbee.com`. The link's code is an optional tracking-URL input; without it, enabled
universal providers are asked. No email address, phone number or account is submitted.

Budbee and Instabox both belong to Instabee Group but keep separate trackers.

## Numbers

Archived Budbee tracker addresses carry thirteen digits or twelve letters and digits. Both
layouts are printed by other carriers too, so no rule claims them.

## Retrieval

The adapter makes the tracker page's own requests to `tracking.budbee.com/api`:

- `/v3/orders/{id}/meta`, without the code, tells a locker order (`BOX`) from a door delivery
  (`DELIVERY`);
- `/box/{id}` and `/box/{id}/checkpoints` give a locker order's state and history;
- `/v3/orders/{id}` gives a door delivery's state and the messages beside it.

The code goes in the `Authorization` header, as it is in the link.

The two kinds share state names and not their meaning: `Delivered` is a parcel waiting in its
locker, and at the door one its recipient has. The status map keys them `BOX/…` and `DELIVERY/…`.

The tracker shows part of a locker order to anyone who has its ID, with the recipient's details
hidden. The adapter takes only a reply that says the code was accepted (`authorized`), so it never
reads a parcel whose link it does not have. A refused code is inconclusive: it proves nothing about
the parcel.

A locker history that cannot be read leaves the order's current state (`summary`). A door delivery
states where it stands and no earlier scan; its messages are free text, so they carry no stage.

Locker and door codes, the parcel's PIN, identity checks and the recipient's email address and
phone number are left out. An error about an unknown reply names its fields, never their values,
and request diagnostics are dropped because they hold the link's code.

## Limitations

The reply layouts come from the tracker's script and from replies to public parcel IDs. No reply to
an accepted link has been seen, so a door delivery's fields and the wording of a locker's history are
as the script reads them.

Budbee's messages carry a `bdb.ee` short link, which does not name the parcel, so it is not a
tracking-URL input. The [shop link reader](../../core/shopLinks) follows its redirect and gives the
parcel with the complete link, when that is where it leads. Where a valid short link leads has not
been seen.

## Links

The library reads the number from `/{language}/{number}`, with or without `/verify`, and from the
`verifyTrackingId` parameter on both hosts. A link without a code names the parcel and opens nothing,
so there is no tracking-page template.

## Testing

Set `BUDBEE_TRACKING_NUMBER` and `BUDBEE_TRACKING_URL` outside the repository and run
`npm run test:carriers:live -- carriers/budbee/adapter.live.test.ts`.
