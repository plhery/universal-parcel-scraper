# Fixtures

`record.xml` is synthetic: the Kingtrans platform's record layout, as other tenants answer it, with
an invented waybill, partner number, reference, places and clocks. `list.html` is Make Fly's list page
trimmed to its form and table, holding the invented waybill. `not-found.xml` is Make Fly's record for
another tenant's public number, which it does not hold, with that number replaced by an invented
one, and `no-session.json` the record request's answer without the list page's session, with its
stack trace cut after the exception. Line endings are normalized.
