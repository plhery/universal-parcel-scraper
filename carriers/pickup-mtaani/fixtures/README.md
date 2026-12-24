# Pickup Mtaani fixtures

- `found-agent.json` and `found-doorstep.json` are the tracker's live replies for the two public
  samples in `numbers.json`, stripped: the customer's name and phone, the release code, riders, the
  seller, the estate a door-to-door parcel goes to and the package's contents are gone or replaced,
  and each row's sentence is synthetic, the release code's too: `0000` stands for the code. The
  states, times, services and pickup points are the replies' own.
- `not-found.json` is its HTTP 404 reply for an invented code, without its request ids.
