# Sagawa Express

Reads the current state of a Sagawa Japanese domestic waybill (10 or 12 digits, printed
hyphens dropped) through the official app's home-screen widget. The answer is a status
only: no history, no scan times, no places. The official tracking link is recognized.

## Why the widget

Sagawa reopened its shipment inquiry after suspending it over unauthorized access, as
[Netshop Impress reports](https://netshop.impress.co.jp/n/2026/10/26/16922), but the inquiry
host, `k2k.sagawa-exp.co.jp`, answers Akamai's Access Denied to networks outside Japan. The
search page the catalog gives, `www.sagawa-exp.co.jp/howto-search/`, posts the waybill there.
The widget of the Android app `jp.co.sagawa.SagawaOfficialApp` gives one state per waybill,
and that is all this adapter reads. The app shows history only by opening the inquiry page.
The widget's host now answers the same Access Denied outside Japan, so a consumer outside
Japan sends it through a Japanese exit. Through one, the inquiry page answers too: it is the
lead for a history.

## How it works

1. `app`: `POST https://www.e-service.sagawa-exp.co.jp/o/wtx/rest/apiOfficialApp/UpdateWidget`
   with the JSON body `{"trackingNo": number, "callType": "2"}`. `callType` 2 is the
   widget's periodic refresh; 1 registers a widget and refuses a delivered parcel, so it
   is never sent. No account, session or device token is involved.
2. The request carries the app's `X-Api-Key`. That key is compiled into the app, the same
   for every install, and is included with the maintainer's approval. Without it the edge
   answers Access Denied.
3. The User-Agent is the host's own (`SCRAPER_USER_AGENT`, or the package default) unless
   it names a browser, in which case the app's `okhttp/3.10.0` is sent. The Akamai edge in
   front of the API has refused browser User-Agents with its Access Denied page, and the
   app never sends one.

## Recognition

Detection offers a 12-digit number only when the first eleven digits, divided by seven, leave the
last digit. Yamato and Japan Post print numbers with the same check digit, so recognition asks
Sagawa beside the other carriers only for parcels looked up from Japan, and for others once they
have all missed the number. Any state the widget gives for the waybill says Sagawa knows it, a
state the adapter cannot read included; the widget's no-data answer says it does not.

## Reading the answer

- The reply's `baggageInfo.trackingNo` must be the waybill asked for; anything else is a
  schema error. Nothing is read before that check.
- The result has `summary_only: true`, no events, the four-digit state code as
  `provider_code` and the state sentence as `last_status_text`. `last_update` and
  `expected_delivery` stay null: the reply has no time at all, and none is invented.
- Two codes are mapped, from live replies: on the way to the delivery office and delivered.
  The app declares three more but never uses or explains them.
- For any other code, the word in brackets that opens the sentence gives the stage. The words
  are those of the inquiry page, whose results the
  [Wayback Machine keeps](https://web.archive.org/web/*/https://k2k.sagawa-exp.co.jp/p/web/okurijosearch.do*).
  保管中 is a parcel kept at the delivery office for the day asked for or until a new round is
  arranged, as [Sagawa's questions and answers](https://www.sagawa-exp.co.jp/faq/) explain, so it
  is in transit. A word the shared rules do not know leaves the state `unknown` with no stage.
- The sentence stays whole, with the branch and phone number it can name. Nothing else in the
  reply is projected.

## Failures

- A `422` carrying only the widget's no-data error (お荷物データが登録されておりません) is
  not found. The widget says the same for a waybill that is not registered yet, one past
  the inquiry window and one that never existed, and does not tell them apart.
- Any other `422` refusal is inconclusive, and a malformed reply is a schema error.
- `401` and `403` are challenges, never not found, and so is an HTML page in place of a
  `200` or `422` JSON reply. `429` is rate limited and keeps `Retry-After`; `404` and
  `410` are transport failures. Any other status keeps its HTTP kind whatever the body, so
  a `503` error page is maintenance with its `Retry-After`, not a challenge.
- Network failures are reported without the request, so the key never reaches a
  diagnostic.

## Limitations

- No history: the widget has a single state.
- Numeric waybills overlap Japan Post, Yamato and other carriers, so their shape does not
  select Sagawa automatically; detection only suggests it, among others, for 12 digits
  whose last digit is the remainder of the first eleven divided by seven. Choose the
  carrier explicitly for a ten-digit waybill or to skip the other suggestions.
- A revoked key needs a new release; there is no automatic refresh.
- The API's host serves Japan only: from elsewhere it answers every request, its root included
  and with or without the key, with Akamai's `403` Access Denied page, which reads as a
  challenge. Lookups need a Japanese exit.

## Testing

`npm run test:carriers:live -- carriers/sagawa` first asks the API host's root whether this
network gets Access Denied. From Japan it sends a well-formed waybill the widget has no data
for and expects not found; from elsewhere it expects that request refused as a challenge. Set
`SAGAWA_TRACKING_NUMBER` to a real waybill, outside Git, to read one state from Japan.
