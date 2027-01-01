import type { JntCargoNetwork } from '../j-and-t-cargo/parser.js';
import { jntCargoPhStage } from './status.js';

/** The waybills the search box of the tracking page takes: twelve or thirteen digits, R and eight digits, or JTC5 and eleven digits. */
const WAYBILL = /^(?:\d{12,13}|R\d{8}|JTC5\d{11})$/;

export const JNT_CARGO_PH: JntCargoNetwork = {
  id: 'j-and-t-cargo-ph',
  name: 'J&T Cargo Philippines',
  endpoint: 'https://office.jtcargo.com.ph/official/waybill/trackingCustomerByWaybillNo',
  language: 'EN',
  accepts: number => WAYBILL.test(number),
  layout: 'J&T Cargo Philippines takes a waybill of twelve or thirteen digits, R and eight digits, or JTC5 and eleven digits',
  stage: jntCargoPhStage,
};
