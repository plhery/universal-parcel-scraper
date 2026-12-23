/** J&T Thailand's waybills. Its website shows one only with the last four digits of the sender's or recipient's phone. */
export const THAI_WAYBILL = /^JTTH\d{12}$/;

/** J&T Thailand's own tracking page with the waybill filled in: the Philippine page does not know it. */
export const thaiTrackingUrl = (waybill: string): string => `https://www.jtexpress.co.th/service/track?waybillNo=${waybill}`;
