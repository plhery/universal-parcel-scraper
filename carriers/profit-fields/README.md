# Profit Fields

The adapter reads EWS references from Profit Fields' anonymous guest tracking API.
Its official page posts a one-item `trackingNumbers` list to `8dt.com/api/tracking/query`,
without an account, cookie jar or verification token. The query identity, record id and
tracking number must agree before history is accepted. HTTP recognition uses this same
bounded request; the supported EWS layouts remain low-confidence suggestions until confirmed.

Only the number-bound `found: false`, `status: notfound` record with empty history and
parcel fields means not-found. API errors, refusals, rate limits and malformed replies
retain their failure kinds. Enabled universal providers remain available.

The detailed timeline is returned newest first. Each scan's stated UTC offset is preserved;
an unlabelled clock stays local. The record's state is its newest scan's, which the timeline
can leave uncoded, as it does a customs clearance; only a different code on that scan
contradicts it. The separate process diagram is a summary, not extra scans.
Sending a parcel to a local carrier or processing it at a destination facility is transit.
Only explicit out-for-delivery wording refines the broad last-mile code.
iMile's scans on the last mile keep iMile's stage, whatever state the portal gives them: it codes a
hub's "Received." as signed, a day or more before the delivery.
A consolidated line writes the destination's country code ahead of every place, or alone where it names none:
the code is left out of a scan before the landing and of the line's sorting centre.

The field called `carrier` contains a commodity label and does not identify a delivery company.
The recorded transfer reference stays whole; its issuer can propose a separate confirmation.
The record's `receiver` is read as the recipient's name. The receiver type of iMile's delivery is the
delivery note when it names a spot, such as a back door, and else the signatory; the place SpeedX's
delivery says the parcel was left at is the delivery note too. Scans keep their whole wording and place;
a recipient, a signer, a phone or a link after the wording is left out only where the status map reads it.
Customer order references and diagram details are omitted.
The delivery signature date and elapsed-day counter are not an estimate.

## Testing

Supply `PROFIT_FIELDS_TRACKING_NUMBER` and `PROFIT_FIELDS_UNKNOWN_NUMBER` privately:

```sh
npm run test:carriers:live -- carriers/profit-fields/adapter.live.test.ts
```
