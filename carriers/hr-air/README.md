# HR Air

HR Air (HR Air Limited) is a freight forwarder in Jersey and Guernsey with an office at Heathrow, offering
collection and delivery services. Its site is hrair.co.uk. Select the carrier explicitly.

## How it works

1. `direct`: one `POST https://hrair.couriernavigator-secure.com/json/search/trackingdownload` with the number
   as `consign_note`, the search its Courier Navigator tracking page makes, without a login, cookie, CAPTCHA
   or browser.

The tracker runs on Courier Navigator, as [UBX UK's](../ubx-uk/README.md) does, and the adapter shares its
reader and status ids: the job must carry the number asked, an empty job list is read as not found, events
keep their wall clocks and are staged by their status id, and a job handed to another network hands on its
forwarding reference.

## Notes

- The page shows the forwarding reference of a job passed on, without a link to its tracker, and flight legs
  from a separate request, which are not read. The adapter hands the reference on, and names the network only
  when the reply's link and the reference's shape agree.
- The Courier Navigator host's own page still carries the name Huelin Renouf Airfreight.

## Limitations

- No found reply has been seen, so the fixtures are synthetic, shaped as the page's scripts read the reply.

## Numbers

HR Air publishes no number format, and no public page shows one of its job numbers, so there is no rule.

## Links

The tracking page on hrair.co.uk opens numbers from its `consign_note` parameter and sends the search to
`hrair.couriernavigator-secure.com`. That host's own tracking page sends its search to an older host the
browser refuses, so links go to hrair.co.uk.

## Testing

Set `HR_AIR_TRACKING_NUMBER` and optionally `HR_AIR_UNKNOWN_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/hr-air`.
