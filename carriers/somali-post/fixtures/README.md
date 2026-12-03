# Fixtures

The files follow the shape of the tracking page's `GET /api/track/{number}` reply: `trackingId`, `status`
and `history`, and for an item it holds, `stateCode`, `latestEventCode`, the origin and destination with
their codes, and each scan's UPU event code, name, explanation, place and time.

`pre-arrival.json` is the tracker's live reply for a public Royal Mail sample from
[Reddit](https://www.reddit.com/r/royalmail/comments/1w25nnx/if_you_experienced_this_please_reply/), an
item that never went to Somalia: the reply every code without a scan in Somalia gets.

No public Somali Post number is known, so `inbound-delivered.json` (mail from Germany delivered in
Somalia, with a repeated scan and instants) and `customs.json` (mail from China held by customs, with
clocks that name no zone, newest first) are synthetic, in the layout the page's script reads. Their item
codes, offices and dates are invented.
