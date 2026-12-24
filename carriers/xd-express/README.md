# XD Express

XD Express (迅达速递), run by Global Trades Melbourne Pty Ltd, is a Melbourne parcel line to China for milk
powder, health products, small appliances and food, cleared through customs with partners including EMS.
Its sister brand 迅雷速递 shares its tracker. Its site is xdexpress.com.au.

## Numbers

Its waybills read `XD`, eight digits and `AU` on the public samples. Detection suggests it for that
shape with low confidence, and recognition asks the query page.

## Retrieval

Its tracker is an ASP.NET WebForms page without a login or CAPTCHA. The adapter reads the form at
`Express.aspx` on www.xdexpress.com.au for its view state, then posts it back with the number in `txtNo`,
as the page does; a post without the view state gets the empty form back. The answer heads the waybill's
rows with its number, which the adapter checks, the Chinese courier's number it was handed to, its origin
and its destination city. An unknown number gets an empty block reading 没有跟踪信息 ("no tracking
information") with HTTP 200.

The rows come oldest first, each a wall clock to the minute and a sentence: XD's own scans up to customs
clearance in China, then the Chinese courier's, quoted with its couriers' names and phones, hotlines and
a parcel point's address. The adapter keeps each sentence without the asides in brackets, the couriers'
names and the clauses that name a person or a phone or begin with advice, and takes the city a Chinese
courier's row begins with as its place. The courier on the round, who signed and the parcel point are
result fields read from the whole sentence. It stages the rows by their scan words (`statuses.json`) before
the shared wording rules, as the Chinese courier's collection after clearance moves the parcel on. The
handed-to number is the delivery tracking number; the page does not name its courier, so the delivery
carrier stays unnamed. The destination city is the recipient's address.

## Links

Its tracker looks numbers up by posting its form back, so no address names one.

## Testing

```sh
npx vitest run --config vitest.carriers-live.config.ts carriers/xd-express/adapter.live.test.ts
```

`XD_EXPRESS_TRACKING_NUMBER` replaces the first public sample, and `XD_EXPRESS_UNKNOWN_NUMBER` the
invented number.
