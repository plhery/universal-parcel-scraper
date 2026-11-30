import type { CarrierResult } from '../../core/result/index.js';
import { normalizeCourierPortalNumber, parseCourierPortal, type CourierPortalTenant } from '../logisimple/portal.js';
import { classPackageStage } from './status.js';

export const PROVIDER = 'Class Package';
export const CARRIER = 'class-package';
export const CLASS_PACKAGE_ORIGIN = 'https://classpackage.pt';

export const CLASS_PACKAGE: CourierPortalTenant = {
  carrier: CARRIER, provider: PROVIDER, origin: CLASS_PACKAGE_ORIGIN,
  // The portal software's form examples and its other tenants' codes are twelve digits.
  layout: /^\d{12}$/, layoutMessage: 'Enter a twelve-digit Class Package shipment code',
  stage: classPackageStage,
};

export const normalizeClassPackageNumber = (raw: string): string => normalizeCourierPortalNumber(raw, CLASS_PACKAGE);
export const parseClassPackage = (html: string, number: string): CarrierResult => parseCourierPortal(html, number, CLASS_PACKAGE);
