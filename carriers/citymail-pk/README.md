# CityMail Pakistan

CityMail Pakistan (CITYMAIL LLC) is a Karachi mail management and cross-border e-commerce company, with a
second head office in Dubai. It delivers Pakistani online shops' orders to the United Arab Emirates, Saudi
Arabia, Oman, Kuwait and Bahrain with cash on delivery, and forwards parcels through its warehouses in the
UAE, Saudi Arabia, the United States and the United Kingdom. Its site is citymail.com.pk. It is not
[CityMail](../citymail/README.md), the Swedish carrier, so its aliases leave out a bare "CityMail".

CityMail Pakistan parcels use enabled universal providers. There is no dedicated adapter.

## Why there is no adapter

CityMail refuses automated lookups. Its tracker, `my.citymail.com.pk/track`, answers a client it takes for a
script with "Unauthorized access attempt detected", and warns that its address is recorded and that further
unauthorized activity may result in legal action.

So the library never asks CityMail's own servers. Don't try them another way: no browser, other network or
app endpoint in place of the adapter. It can come back if CityMail offers a public interface or agrees to be
asked.

## Notes

- The tracker ignores a number in its address, so the link names none.
- `statuses.json` keeps the wordings the tracker showed, with their stages.
- The live checks of front pages, tracking links and search pages leave its site out, for the same reason.

## Numbers

Consignment numbers are nine characters, the length at which the page's script looks one up. Many carriers
print nine digits, so no detection rule offers CityMail Pakistan. The samples and their sources are in
[`numbers.json`](numbers.json).

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
