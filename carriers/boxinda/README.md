# Boxinda Logistics

Boxinda Logistics (博信达物流, Beijing) delivers orders from a merchant's warehouse within Beijing. Its site,
kd.bjbxd.com.cn, redirects to a tracking page on the firm's TMS host, whose form the adapter posts.

## How it works

1. `direct`: one `POST https://b.lqserver.com:8089/tms/tracking/` with the form fields `ano` (the number) and an
   empty `img`, as the page's form sends them. No cookie, token, captcha or account.
2. `retry`: one more request when the first fails to reach the host or hangs. The first gets half of the budget.

- A list whose only row is `无物流信息` is the page's answer for an order it does not know, which is not found. A
  page without the list is a changed site, and a non-200 reply is a moved route.

## Notes

- The page fills its search box with the number it answers for, on a found and an unknown order alike, so the box
  confirms only which number was asked. The page answers the whole number only, not a part of it.
- Rows run oldest first. Each is a label in brackets, a wall clock without a zone and a text. The firm delivers
  within Beijing, so each row keeps its wall clock and gains the instant it is in Shanghai's zone.
- The label gives the stage; `statuses.json` records each label.
- Rows name the recipient's district and partly masked address, the driver and the driver's mobile, and the
  masked code the recipient signs with. A scan keeps its label and the text before
  them. The address, without its masked end, and the driver with their mobile are result fields.
- The host answers on port 8089, which some networks block. Its live test needs a network that reaches it.

## Limitations

- No location, delivery estimate, weight, service name, sender or recipient's name.

## Numbers

The sample is A and fourteen digits, which no detection rule takes, and the adapter answers explicit selection for
any order of 6 to 30 letters and digits. The sample and its source are in [`numbers.json`](numbers.json).

## Testing

`npm run test:carriers:live -- carriers/boxinda` tracks the public sample, or the number in
`BOXINDA_TRACKING_NUMBER`, and checks an invented order, or the one in `BOXINDA_UNKNOWN_NUMBER`, reads as not found.
