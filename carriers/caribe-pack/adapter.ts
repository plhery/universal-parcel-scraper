import { iplusAdapter, type IplusTenant } from '../domex-do/iplus.js';
import { statusMap } from './status.js';

export const TENANT: IplusTenant = { id: 'caribe-pack', provider: 'Caribe Pack', url: 'https://caribepack-erp.iplus.app/fe/lg-es/ut/Estatus.aspx', statusMap };

export const adapter = iplusAdapter(TENANT);
