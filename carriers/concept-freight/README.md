# Concept Freight

Tracks Concept Freight's shipments by PRO number.

Concept Freight & Logistics is a warehouse and distribution company in Cerritos, California, that
delivers locally and regionally with its own trucks. Its site is conceptfreight.com.

## How it works

1. `direct`: one `GET https://www.conceptfreight.com/cgi-bin/wbprotrk?wbfb={pro}&wbscac=&idbutton=Trace`, as the trace's form sends
   it. It needs no cookie, key, CAPTCHA or browser.
2. `retry`: one more try after a lookup that fails to connect or hangs. The first try gets half
   of the budget.

- The trace is `wbprotrk`, the PRO trace of the TGIF freight system, read by
  [wbprotrk.ts](../numark-transportation/wbprotrk.ts), which [NuMark Transportation](../numark-transportation/README.md)
  also uses.
- A PRO number without a bill is HTTP 200 with "Error: Bill not found" and the number back in the
  form. "Invalid Pro number" refuses a number shorter than five or longer than nine digits; the
  adapter sends only five to nine digits.
- The adapter keeps an answer only when its `Pro:` heading is the number asked.

## Notes

- No Concept Freight shipment has been seen. The trace answers an unknown number with the platform's
  absence message, which the shared reader reads unchanged; a found bill is read in the layout
  NuMark's and JTS Express's traces give. Its own status wordings have not been seen, so no row
  gets a stage and the status stays unknown.
- Rows keep wall clocks in `local_time`: the page names no zone.
- Who signed for a delivery is kept, and of the parties the consignee's name, town, state and ZIP
  code and the shipper's name; manifest numbers and references are not.
- The Tracking link in the menu of conceptfreight.com opens the trace's form.

## Limitations

- No estimate, weight, service or proof of delivery.
- Five to nine digits are shared by many carriers, so no rule claims them and preflight does not
  ask Concept Freight. A PRO number reaches the adapter when it is filed under the carrier or opened
  from a link to the trace.

## Testing

Set `CONCEPT_FREIGHT_TRACKING_NUMBER` (and `CONCEPT_FREIGHT_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/concept-freight`.
