# Jomalls

Jomalls (九猫国际物流) is a Guangzhou forwarder that weighs parcels at its export centre and hands them to China Post or
to a line such as SFC's. 17TRACK lists it as Jomalls, with the site jomalls360.com, which no longer answers.

## How it works

1. `direct`: one `GET https://express.jomalls.com/its-api/guest/queryTrack?nos={number}&companyId=1509095506715103233`, as the
   firm's guest page sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

The request, the reply's checks and the reading of its scans are in [`its.ts`](its.ts): the system, goto56's ITS, serves
other forwarders' guest pages the same way.

## Notes

- The company id is the one the system gives for the firm's host, which its start page asks for. Without it the lookup
  answers a parcel the firm holds with a system error.
- `此单尚未生成轨迹` (no track yet) is the answer for a number the firm does not hold and for one without a scan alike: both
  are not found. Another failure code settles nothing.
- Each row states its offset, China's, also for a row at an airport abroad, and is dated by it.
- A parcel on SFC's line carries SFC's rows: they take SFC's map, and the flight's estimated departure and arrival, written
  ahead, are left out as SFC's adapter leaves them out.
- `oriNumber` is the number the parcel is delivered under. SFC's delivery notice names its courier; without one, the
  carrier is named when the number is one carrier's alone, such as China Post's.
- The tracker words its own rows in Chinese only. Providers' English copies of them are in the map too.

## Limitations

- The rows end where Jomalls' or its line's leg does: the delivering carrier's own scans come from that carrier.
- No delivery estimate or weight is given.

## Numbers

Its numbers read `JMWL`, ten digits and `YQ`, the waybill layout of a shipping system many Chinese
forwarders use behind their own four-letter code. Providers file them under Jomall, and no other
carrier prints the code, so the rule is high confidence.

## Links

The guest page looks up the number in its `nos` parameter.

## Testing

Set `JOMALLS_TRACKING_NUMBER` (and `JOMALLS_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/jomalls`.
