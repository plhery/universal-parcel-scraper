import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

const STATUS = new Map<string, ClassifiedStatus>([
  // The shipper's instruction, recorded before Yamato takes the parcel in.
  ['出荷指示', { status: 'pending', stage: 'registered' }],
  ['荷物受付', { status: 'in_transit', stage: 'accepted' }],
  ['発送済み', { status: 'in_transit', stage: 'in_transit' }],
  // A parcel that crosses a border: taken in abroad, then sent on between countries.
  ['海外荷物受付', { status: 'in_transit', stage: 'accepted' }],
  ['海外発送', { status: 'in_transit', stage: 'in_transit' }],
  // Going through customs, between 海外荷物受付 and the domestic leg.
  ['通関中', { status: 'in_transit', stage: 'customs' }],
  ['配達完了', { status: 'delivered', stage: 'delivered' }],
  ['配達完了（宅配ボックス）', { status: 'delivered', stage: 'delivered' }],
  ['持戻（ご不在）', { status: 'exception', stage: 'failed_attempt' }],
  ['持戻（置き配不能）サイズオーバー', { status: 'exception', stage: 'failed_attempt' }],
  ['持戻（宅配BOX不可）120以上', { status: 'exception', stage: 'failed_attempt' }],
  ['持戻（休業）', { status: 'exception', stage: 'failed_attempt' }],
  ['持戻（その他）', { status: 'exception', stage: 'failed_attempt' }],
  // Brought back and passed on, alone or after the absence it follows.
  ['持戻（引継中）', { status: 'exception', stage: 'failed_attempt' }],
  // The recipient asked for another round; the parcel is at the depot until then.
  ['依頼受付（再配達）', { status: 'in_transit', stage: 'in_transit' }],
  ['配達日・時間帯指定（保管中）', { status: 'in_transit', stage: 'in_transit' }],
  ['輸送中', { status: 'in_transit', stage: 'in_transit' }],
  ['作業店通過', { status: 'in_transit', stage: 'in_transit' }],
  ['配達店到着', { status: 'in_transit', stage: 'in_transit' }],
  ['配達準備中', { status: 'in_transit', stage: 'in_transit' }],
  ['配達中', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['持ち出し中', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['転送', { status: 'in_transit', stage: 'in_transit' }],
  ['輸送経路修正', { status: 'in_transit', stage: 'in_transit' }],
  ['調査中', { status: 'exception', stage: 'exception' }],
  ['配達担当店保管中', { status: 'in_transit', stage: 'in_transit' }],
  ['ご来店予定（保管中）', { status: 'in_transit', stage: 'ready_for_pickup' }],
  ['保管中（ご指定店）', { status: 'in_transit', stage: 'ready_for_pickup' }],
  ['引渡', { status: 'in_transit', stage: 'in_transit' }],
  ['委託先引渡', { status: 'in_transit', stage: 'in_transit' }],
  ['返品', { status: 'exception', stage: 'exception' }],
  ['返品完了', { status: 'exception', stage: 'returned' }],
]);

// 持戻 is a parcel brought back from its round undelivered; the brackets give the reason.
const BROUGHT_BACK: ClassifiedStatus = { status: 'exception', stage: 'failed_attempt' };

export function yamatoStatus(description: string): ClassifiedStatus | undefined {
  return STATUS.get(description) ?? (description.startsWith('持戻（') ? BROUGHT_BACK : undefined);
}

/** Whether a label starts the way back to the sender: 返品, or 返品完了, the sender having the parcel. */
export const yamatoReturns = (description: string): boolean => description === '返品' || description === '返品完了';

const STAGE_BY_WORDING = new Map<string, Stage>([...STATUS].map(([label, status]) => [normalizeStatusWording(label), status.stage]));
const BROUGHT_BACK_WORDING = normalizeStatusWording('持戻（');

/** What the map says about one scan: its exact label, or any label for a parcel brought back. */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => STAGE_BY_WORDING.get(wording) ?? (wording.startsWith(BROUGHT_BACK_WORDING) ? BROUGHT_BACK.stage : undefined),
  gaps: [],
};
