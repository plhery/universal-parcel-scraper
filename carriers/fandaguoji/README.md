# Fardar International

Fardar International (颿达国际, FDE) is a Shenzhen international express company with stations of its own in South
China and at destinations such as Taiwan, Hong Kong and Vietnam, and partners elsewhere. Tracked through its own
tracker, an ASP.NET page on a bare address. Not Fardar Express Domestic (`fardar-express-lk`), a separate Sri Lankan
company with its own system.

## How it works

1. `direct`: one `GET http://43.247.68.241:8028/queryEn.aspx?TrackNum={number}`. It needs no cookie, token, account
   or browser. The page holds a "Track Info" table with the waybill's summary and a "Track Result" table with its
   rows, each a wall clock, a station and a status.
2. `retry`: one more request when the first fails to reach the server or hangs. The first gets half of the budget,
   so the retry fits in the rest.

- The tracker serves no HTTPS and has no host name, so the carrier has no canary URL.
  `query.aspx` is the Chinese version of the same page, a postback form.
- "No Waybill Info" with "No Track Result！" is the answer for a waybill the tracker does not know, which is not
  found. Both tables must name the whole number asked; a page without them is a changed reply, or a browser check.

## Notes

- Fardar's own rows are short English phrases (PICKED UP, ARRIVED AT FDE … STATION) or Chinese ones; a partner's
  rows abroad, and the Chinese courier's it forwards to, are relayed whole. The tracker repeats a pick-up in two
  cases; rows at one clock read once.
- A `转单：` row gives the number of the carrier the parcel is forwarded to. It is reported as the delivery carrier's
  number when that carrier's own rules claim it at high confidence, as SF Express's do.
- The rows' clocks state no zone and belong to whichever station wrote them, in China or abroad, so each keeps its
  wall clock alone. A relayed row without a station is placed by the city it opens with.
- The relayed rows name couriers with their mobiles, a store's street address and closing notices, and the last
  row can name who signed or received the parcel. A row keeps its first words without them, and the courier of the
  round, who signed and the point that holds the parcel have their own fields. The summary gives the destination
  country, in two or three letters. Its origin, which can name the sender, is not read, nor the proof-of-delivery
  photos the page links.

## Limitations

- No weight, delivery estimate, service or recipient.
- A forwarding number no carrier's rules claim at high confidence names no delivery carrier.

## Numbers

The public samples are ten or eleven bare digits, shapes many carriers' numbers share, so detection does not offer
Fardar; the adapter answers explicit selection. The samples and their source are in [`numbers.json`](numbers.json).

## Links

The search link is the English page of the tracker on 43.247.68.241:8028, over plain HTTP as it serves no
HTTPS.

## Testing

`npm run test:carriers:live -- carriers/fandaguoji` tracks the public sample, or the waybill in
`FANDAGUOJI_TRACKING_NUMBER`, and checks an invented waybill, or the one in `FANDAGUOJI_UNKNOWN_NUMBER`, reads as not
found.
