# Sense United

Sense United (广州三色联华货运有限公司, 三色联华) is a Guangzhou forwarder with branches in Shenzhen, Yiwu,
Shanghai, Wenzhou and Zhongshan. Its site is sense-untied.com, whose home page carries the tracking form.

## How it works

The form posts the number to the site's WordPress lookup, which passes on the track interface of the firm's Hualei
(华磊) tenant unchanged. The reply is read by the platform's shared reader in [gzyl/hualei.ts](../gzyl/hualei.ts).

1. `direct`: one `POST https://www.sense-untied.com/wp-admin/admin-ajax.php` with
   `documentCode={number}&action=order_position_find`, the form's request, with no cookie or token.
2. `retry`: one more request when the first fails to reach the lookup or hangs. The first gets half of the budget.

## Notes

- The form's script names the site's bare IP, which no longer serves the lookup; the site's own address does.
- The tenant's own host is not shown, so the platform's no-row answer is read as not found, as the form shows it, for
  an order without scans too.
- The reply is GBK, as its header says. The form also reads it one array deeper, which is unwrapped.
- No record has been seen, so rows are staged by the shared wording rules and keep their wall clocks: rows a partner
  abroad writes can come on its clock, which the record does not name.

## Limitations

- No Sense United parcel has been seen found under a public number: a found record is read in the layout the
  platform's other tenants give. The live check covers the route and its not-found answer.
- No number shape is known, so a delivery carrier's number in the record is not told from the forwarder's own.
- The form takes the number from its field, so the catalog has no tracking link.

## Numbers

No public page shows a Sense United number, so there is no rule and detection never offers the carrier: parcels reach
it by an explicit carrier or a universal provider's carrier name. The adapter takes 6 to 40 letters, digits and
dashes, as the platform does.

## Testing

Set `SENSE_UNITED_TRACKING_NUMBER` (and `SENSE_UNITED_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/sense-united`.
