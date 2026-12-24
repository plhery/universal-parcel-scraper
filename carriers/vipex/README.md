# VIPex

VIPex Company Limited sends parcels between its offices at VIP bus stations in Accra, Kumasi,
Sunyani, Tamale and Techiman, across Ghana. It is on the Postal and Courier Services Regulatory
Commission's list of licensed courier operators. `vipex.com.gh` redirects to `vipexparcels.com`.

## How it works

1. `direct`: `GET https://app.vipexparcels.com/v1/public/tracking/<code>`, the lookup the parcel page's script
   makes. It needs no session or token.
2. `retry`: one more read after a network failure or a timeout. The first gets half of the budget.

- The reply is JSON: the parcel in `data` with its code, a status label, its sending and destination offices,
  the times it was registered, sent and reached the destination office, and a timeline of labelled steps, each
  an instant with its offset. The code must be the one asked.
- A code the tracker holds nothing for gets HTTP 404 with "Parcel not found for the supplied tracking code". Only
  that answer is not found. Another 404 message is a tracker out of service, as are a redirect and another error
  status; HTTP 403 or a verification page is a challenge, and a reply that is not the expected JSON is a schema
  failure.

## Numbers

The tracking code is printed on the sending receipt, with a QR link to its page. No public page
shows a whole code or its layout, so there is no rule.

## Notes

- The parcel's status label sets its stage; the newest staged step stands in when the label is not mapped.
  "At destination office" waits for collection at the destination office, which becomes the pickup point.
- When the timeline is empty, the history is the three journey times the page draws, in its own words.
- The reply holds the receiver's whole name; the page shows the first name and the other names' initials, or two
  letters of a name of one word, and so does the result. The amounts paid and to pay are dropped.
- No public code is known, so the parcel reply is checked against a synthetic reply in the shape the page's
  script reads.

## Links

`vipexparcels.com/track/<code>` (or `/tracking/`, `/tracker/`, and the same paths on
`vipexparcel.com`) opens one parcel. The www hosts fail their certificate check.

## Testing

Set `VIPEX_TRACKING_NUMBER` outside the repository and run `npm run test:carriers:live -- carriers/vipex`.
The not-found check asks for an invented code unless `VIPEX_UNKNOWN_NUMBER` names another.
