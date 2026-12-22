# Temu order

Tracks one parcel of a Temu order through the link of the Share tracking button in the Temu app and
website. The link opens the parcel's steps to anyone who has it, so no account, session or credential
is involved. It is the only public source of what happens before the delivery carrier's first scan:
the departure from Temu's warehouse, the flight and the customs clearance, which can take most of the
trip and which the delivery carrier's own tracker does not show.

## How it works

1. `trawl`: the short link (`share.temu.com/<code>`) is asked once without following it. It redirects
   to `www.temu.com/bgst_share_express.html?record_id=…`, which the private browser service opens
   (TRAWL): a plain request gets Temu's bot check, a script answered with HTTP 200. The parcel is in the
   state the page renders from, `window.rawData.store.trackInfo`.
   When Temu answers with its puzzle, and `TEMU_ORDER_BROWSER_PROXY_URL` names an HTTP(S) proxy, the page
   is opened once more through it. The puzzle meets an address that opens many pages in a short time, a
   datacenter's proxy as well as any, so the lookups of the hours that follow start with the proxy.
2. `retry`: one more attempt after a network failure.

## Notes

- Its tracking number is the parcel's own, the delivery carrier's, which Temu gives the buyer. The page
  shows it with its middle starred, so the answer is inconclusive when what is left of it does not fit
  the number asked about. The link and its code name no parcel, and each press of the button gives
  another link.
- The page names the delivery carrier, which becomes `delivery_carrier`. A name the catalog does not know
  leaves the number as `delivery_tracking_number`, whose shape may name the carrier.
- The state's keys are written `track_info_list` or `trackInfoList` by the page's version for the
  browser; both are read.
- Times are written on the visitor's clock, from the `timezone` cookie, and in UTC without it. The
  request sends the cookie as UTC, and the parser reads the zone the page's state names.
- `locale_override` carries the sharer's region, language and currency. The language is replaced with
  English, so the steps' words and dates are read in one language.
- The order placed, paid, picked and packed is left out of the events: it is the shop's news. A parcel
  that has only such steps is registered.
- After its own steps Temu relays the delivery carrier's scans, to the minute and in the carrier's words.
  Those name the courier and who signed, which are kept, and the scanning clerk, who is not, as in
  Speedaf's adapter.
- A link opens for fifteen days. A link past them, one its owner stopped and one Temu never gave answer
  alike: the lookup is inconclusive (`session_rejected`), not a missing parcel.
- Errors carry no address, which is the key to the parcel.
- `catalog.tracking.refresh` asks a link at most once in three hours: the steps before the delivery
  carrier's come one or two a day, and an address that asks often meets the puzzle.

## Limitations

- There are no places apart from those in a relayed scan's words, and no estimated day.
- The sharer's nickname and picture are on the page and never read.

## Testing

Set `TEMU_ORDER_TRACKING_URL` and `TEMU_ORDER_TRACKING_NUMBER` outside the repository, with
`FLARESOLVERR_URL`, and run `npm run test:carriers:live -- carriers/temu-order/adapter.live.test.ts`.
