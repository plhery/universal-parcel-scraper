# Brunei Post

Select Brunei Post to read an item's history from Posbru's tracker, the PostGlobal page that
posbru.com.bn links to. The adapter requires a UPU S10 item code and reads each event's
description, office and clock.

## How it works

1. `direct`: logs in with the visitor login the tracking page's script sends for everyone, then
   asks `Api/api/item/getItemStatus` for the item with the token it returns. The token lasts
   the day; the adapter takes a fresh one for each lookup.

## Notes

- The reply names the sender, the recipient with their address, the destination country and, once
  the item is delivered, who took it. The sender's address and the signature image are not read.
  The fixture holds placeholders.
- Clocks have no offset. They are the office's own: Brunei's at its counters, the partner post's
  abroad.
- Items Brunei issues end in BN. Rule `brunei-post-s10` suggests Brunei Post for them, and
  recognition asks its tracker.
- Failures keep their kind but drop the request details, which hold the login or the token.

## Limitations

- The tracker answers items booked through Posbru's counter system. Registered and EMS items
  posted in the same weeks were unknown to it, so its not-found answer only says the item is not
  on this tracker.
- Items sent to Brunei from abroad are not handed to it: no public inbound item shows that its
  tracker holds them.

## Testing

`npm run test:carriers:live -- carriers/brunei-post`
