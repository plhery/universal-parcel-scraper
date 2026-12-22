# EGYPTAIR Cargo

EGYPTAIR Cargo parcels use enabled universal providers. There is no dedicated adapter.

EGYPTAIR Cargo is the air cargo company of EgyptAir, Egypt's national airline, based in Cairo. ParcelsApp and Track123 list it as Egypt Air Cargo or 埃及航空公司, with its site, www.egyptair-cargo.com.

## Numbers

Its tracking form takes EgyptAir's prefix 077 and an eight-digit air waybill whose last digit it checks, so there is no rule.

## Why there is no adapter

Its tracking form opens freight.aero's tracker, which asks for a reCAPTCHA. [CHAMP's history page](https://ebooking.champ.aero/trace/trace.asp) knows the airline as `MS` and answers without a CAPTCHA when asked with a customer's site name, as [Gulf Air's adapter](../gulf-air-cargo/README.md) does. No public page shows one of its air waybills, so no found reply has been seen.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
