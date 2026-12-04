# Fixtures

- `not-found.json`: the lookup's reply for an invented number under Cosmart's tenant, as received: an empty
  `result`, which the page shows as having no tracking information.
- `found-synthetic.json`: an invented job in the layout the tracking page's script reads (the job's number fields,
  `bizTraceVos` rows of `traceName`, `traceNameEng`, `remarks`, place parts and `traceTime`, and `railTraceVos`
  containers with their stops): a clock without seconds, a day without a time, a repeated row and a row without a
  time. No Cosmart number is public, so no real reply is kept.
