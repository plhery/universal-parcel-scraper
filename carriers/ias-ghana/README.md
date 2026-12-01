# IAS Ghana

IAS Ghana parcels use enabled universal providers. There is no dedicated adapter.

IAS (Ghana) Limited of Accra is FedEx's licensee in Ghana. International shipments carry FedEx
numbers and belong to [FedEx](../fedex/README.md); its own tracker covers domestic packages. It is
on the Postal and Courier Services Regulatory Commission's list of licensed courier operators.

## Numbers

No public page shows one of its domestic numbers. The tracker's placeholder example is not a
sample, so there is no rule.

## Why there is no adapter

The tracker at `ecourier.iasghana.com:8051` is a Blazor Server app that looks numbers up over its
SignalR connection, several at once separated by commas. With no public number to check its
replies against, there is no adapter.

## Links

The tracker takes numbers only through its form, so no address opens one shipment.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
