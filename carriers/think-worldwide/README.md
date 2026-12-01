# Think Worldwide

Think Worldwide (Think Worldwide Limited) is a logistics firm in Hedge End, near Southampton. Its site is
thinkww.com. Select the carrier explicitly.

## How it works

1. `direct`: one `POST https://think.couriernavigator-secure.com/json/search/trackingdownload` with the number
   as `consign_note`, the search its Courier Navigator tracking page makes, without a login, cookie, CAPTCHA
   or browser.

The tracker runs on Courier Navigator, as [UBX UK's](../ubx-uk/README.md) does, and the adapter shares its
reader and status ids: the job must carry the number asked, an empty job list is read as not found, events
keep their wall clocks and are staged by their status id, and a job handed to another network hands on its
forwarding reference.

## Notes

- Think Worldwide has a second Courier Navigator host, `lhrthink`, with the same branding. The adapter reads
  `think`, the host thinkww.com's tracking page and login use; `lhrthink` is not read and its links are not
  claimed, since a job booked there may not be in `think`'s data.

## Limitations

- No found reply has been seen, so the fixtures are synthetic, shaped as the page's scripts read the reply.

## Numbers

Think Worldwide publishes no number format, and no public page shows one of its job numbers, so there is no
rule.

## Links

The tracking page on thinkww.com opens numbers from its `consign_note` parameter and sends the search to
`think.couriernavigator-secure.com`. That host's own tracking page stops on a script error before it searches,
so links go to thinkww.com.

## Testing

Set `THINK_WORLDWIDE_TRACKING_NUMBER` and optionally `THINK_WORLDWIDE_UNKNOWN_NUMBER` outside the repository
and run `npm run test:carriers:live -- carriers/think-worldwide`.
