import { iplusAdapter, type IplusTenant } from '../domex-do/iplus.js';
import { statusMap } from './status.js';

export const TENANT: IplusTenant = { id: 'aeropaq', provider: 'Aeropaq', url: 'https://aeropaq-online.iplus.com.do/lg-es/ut/Estatus.aspx', statusMap };

export const adapter = iplusAdapter(TENANT);
