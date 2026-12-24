# Karibu Parcels

Karibu Parcels, with its head office in Diani Beach, Kwale County, carries parcels between towns
across Kenya through its pickup points. It is on the Communications Authority of Kenya's register of
licensed postal and courier operators. Its site now trades as PUDO Express at pudo.express, where
karibuparcels.com redirects.

## How it works

1. `direct`: `GET https://pudo.express/api/track-parcel?tracking_id=<number>`, the lookup the home page's
   tracking form makes. It needs no session, token or phone number.
2. `retry`: one more read after a network failure or a timeout. The first gets half of the budget.

- The reply is JSON: `success` and the parcel in `data` with its number, its status code, its towns, its current
  location and its history, each a status code, a time and a location. The number must be the one asked.
- A number the tracker holds nothing for gets HTTP 404 with `success` false and "No parcel found with the provided
  details". Only that answer is not found. HTTP 422 is a number the form's validation refuses. Another 404, a
  redirect or another error status is a tracker out of service; HTTP 403 or a verification page is a challenge,
  and a reply that is not the expected JSON is a schema failure.

## Numbers

No public page shows a whole tracking number. The form's example is a placeholder, so there is no
rule.

## Notes

- Steps keep the label the form shows for their status code and are staged by that code. Assigned and Picked Up
  keep the stage before them: the form does not say who took the parcel. Arrived stays in transit, since the form
  does not say whether the parcel waits for collection. A code the form does not name keeps its words for the
  shared rules.
- The parcel's own status code sets its stage; the newest staged step stands in for a code without one.
- A time with an offset is an instant; one without is kept as a wall clock in `local_time`.
- The town the parcel goes to is read as the recipient's address. The sender's phone is dropped.
- No public number is known, so the parcel reply is checked against a synthetic reply in the shape the form's
  script reads, and its time format is not confirmed.

## Links

The form reads the number only from its field, so no address opens one parcel.

## Testing

Set `KARIBU_PARCELS_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/karibu-parcels`. The not-found check asks for an invented number unless
`KARIBU_PARCELS_UNKNOWN_NUMBER` names another.
