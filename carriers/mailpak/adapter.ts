import { dispatchScienceAdapter, type DispatchScienceTenant } from '../delivro/dispatchscience.js';

/** MailPak's account on Dispatch Science, whose host serves its tracking page and the tracker the page's script asks. */
export const TENANT: DispatchScienceTenant = { carrier: 'mailpak', provider: 'MailPak', host: 'mailpak.dsapp.io' };

export const adapter = dispatchScienceAdapter(TENANT);
