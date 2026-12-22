# Kuwait Airways Cargo

Kuwait Airways Cargo parcels use enabled universal providers. There is no dedicated adapter.

Kuwait Airways Cargo is the air cargo service of Kuwait Airways, Kuwait's national airline. ParcelsApp lists it as Kuwait Airways Cargo, with its site, www.kuwaitairways.com.

## Numbers

Its air waybills follow the IATA layout, Kuwait Airways' prefix 229 and eight digits, so there is no rule.

## Why there is no adapter

Its tracking page reads `GET https://services.kuwaitairways.com/cargo/api/GetCargoInfo/229/<serial>/en` with no CAPTCHA; the service leaves out its certificate's intermediate, so a client has to bring it. An unknown waybill gets HTTP 200 with `responseCode` `-1` and "Could not find AWB"; a known one has `responseCode` `1`, `currentStatus`, `routing` and `segments` with status codes, dates and flights. No public waybill it knows has been found, so no such reply has been seen.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
