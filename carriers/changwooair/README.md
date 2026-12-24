# Changwoo Air

Changwoo Air (CWA, 昌宇国际, 창우), with offices in Shenzhen and Seoul, carries express parcels and freight between
China and Korea. Tracked through the form on its tracking page.

## How it works

1. `direct`: `GET http://www.changwooair.com/Home/Tracking` opens an anonymous session and gives the form's token,
   then `POST` to the same address with the form `BL_NO={number}` and the token, as the page's form sends it, with the
   session's anti-forgery cookie and the token in the `RequestVerificationToken` header. No account.
2. `retry`: one more lookup in a new session when the first fails to reach the site or hangs. The first gets half of
   the budget.

- `{"checkresult":"no","message":"no data"}` is the tracker's answer for a waybill it does not know, which is not
  found. Another refusal is inconclusive, as is HTTP 400, the form's answer to a token or session it does not take.
  HTML is a browser check or a changed route.

## Notes

- The site answers plain HTTP only.
- The reply does not repeat the number. The tracker answers the whole number only, in either case, and not a part of
  it or a longer one, so a list of rows is read as the waybill asked.
- Each row has a code (`ARRIVE_TYPE`) that gives the stage, and a text naming the place, such as 深圳已取件 or
  韩国 首尔市 派送完毕. `statuses.json` records each code with the text seen for it.
- The Shenzhen and Seoul rows share one wall clock without a zone, so each keeps its wall clock alone.
- The Seoul rows add a line (`派送员`) naming the delivery depot and its courier's mobile. The mobile is the
  courier's phone; the line is left out of the rows' words, and no person is named.

## Limitations

- The public sample is a China-to-Korea parcel; no sample shows the Korea-to-China line, a failed delivery or a
  return.
- No delivery estimate, weight, service name, sender or recipient.

## Numbers

The sample is CW and nine digits, a shape other carriers' rules take, so detection does not name Changwoo Air, and
the adapter answers explicit selection for any waybill of 10 to 15 letters and digits, as the page's form takes. The
sample and its source are in [`numbers.json`](numbers.json).

## Links

The search link is the tracking page (快件追踪) on www.changwooair.com, and the help link its contact page
(联系我们), over plain HTTP as the site serves no HTTPS. A pasted
`www.changwooair.com/Home/Tracking?BL_NO={number}` link, or the same page on its other domain `cwa-express.com`,
is read as Changwoo Air's.

## Testing

`npm run test:carriers:live -- carriers/changwooair` tracks the public sample, or the number in
`CHANGWOOAIR_TRACKING_NUMBER`, and checks an invented waybill, or the one in `CHANGWOOAIR_UNKNOWN_NUMBER`, reads as
not found.
