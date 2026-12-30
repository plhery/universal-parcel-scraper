import { describe, expect, it } from 'vitest';
import { hasPrivateDeliveryDetails, holdsCollectionCode } from './private.js';

describe('private delivery details', () => {
  it.each([
    'Delivered by Mailbox, PIN: 4821',
    'Out for delivery, PIN 4821',
    'Your order is on the way. Share OTP with the rider',
    'OTP is 482193',
    'Delivered with one-time password',
    'Ready at the point, passcode 000000',
    'Delivery code 4821 sent to the recipient',
    '快件已到达驿站，取件码：12-3-4567',
    '快件已到達驛站，取件碼：12-3-4567',
    '包裹已到達自提點，提貨碼 482193',
    '請憑驗證碼 4821 取件',
    'Code de livraison : 4821',
    'Teslimat kodu 4821',
    'Signed for by A. EXAMPLE',
    'Door number 12',
    'Abholcode 123456',
    'Delivered Example Residence, Esc 1 porte 2',
    'Livré escalier 3, porte 12',
    '[Nome Sintético] Seu pacote foi recebido pelo ponto de coleta',
  ])('finds them in "%s"', (text) => {
    expect(hasPrivateDeliveryDetails(text)).toBe(true);
  });

  it.each([
    'Delivered',
    'Recibido por Estafeta',
    'Arrived at the hub, PIN code area 110001',
    'Firma Example GmbH',
    'Shipping label created',
    'Arrived at Porte de Example hub',
    'Your parcel has been left at a safe place (ATL)',
  ])('finds none in "%s"', (text) => {
    expect(hasPrivateDeliveryDetails(text)).toBe(false);
  });

  // A person, an address or a note behind a label that says so; the names are invented.
  it.each([
    'Final delivery, recipient: ANN EXAMPLE',
    'The recipient [Ann Example] could not be reached',
    'The courier is 【Sample Rider】, please be patient',
    'With the delivery courier: Sample Rider',
    'Recipient name: Ann Example',
    'Delivery address: 12 Sample Street',
    'Delivery note: leave it behind the shed',
    'Delivered to your safe place: porch',
    'Your parcel has been delivered to a safe place (Ben Example)',
    'Left with the neighbour: Ben Example',
    'Destinataire : Ann Example',
    'Repartidor: Persona Ejemplo',
    'El mensajero de J&T asignado Persona Ejemplo recolectó tu envío',
    'Entregador: Pessoa Exemplo',
    'Zusteller: Max Beispiel',
    'Neue Zustellanschrift: Beispielweg 1',
    'Adres dostawy: ul. Przykładowa 1',
    'Futár: Példa Péter',
    'Teslimat adresi: Örnek Sokak 1',
    'Курьер: Иванов Пример',
    'ΠΑΡΑΛΗΠΤΗΣ: ΔΕΙΓΜΑ',
    'Kurir: Andi Contoh',
    'Đã giao cho bưu tá: Nguyễn Văn Mẫu',
    '快递员【示例】正在为您派送',
    '准备派件，派件员：示例，电话：',
    '派送员: 示例 010-0000-0000',
    '배달완료 (수령인:홍길동 - 본인)',
    '배송기사 (홍길동)',
  ])('finds the labelled detail in "%s"', (text) => {
    expect(hasPrivateDeliveryDetails(text)).toBe(true);
  });

  // The courier in a carrier's own words, without a label; the names are invented.
  it.each([
    '派件中 派件人:示例員',
    '派件员12345+示例员 正在派件',
    '快件交给示例员（电话:13000000001），正在为您派送',
    'Package will be delivered to your address by Ann Example',
    'Package will be delivered to your address by Dewi Example (+620000000001)',
    'Package will be delivered to your address by April Example',
    'Package will be delivered to your address by Sun Example',
    'Delivering (Sample Courier - Sample Station, 0500000000)',
    'COLLECTION REQUESTED BY Ann Example (Example Estate)',
    'COLLECTION ASSIGNED TO Ann Example (AB12CDGP)',
    'RAMMobile Collected by Ann Example',
    '【示例站】的示例某（13800000000）正在为您派件',
    '快递员示例某正在派件',
    '【Example Site】scanned for delivery; The delivery courier is 【Ann Example】【0500000000】.',
    'Your package is on the way; the courier is Ann Example，500000000, please be patient.',
    'The courier is Atif Example，500000000',
    'The courier is Ina Example, 0500000000',
    'The courier is Onur Example，500000000',
    'Your parcel is being delivered by Flash Express. (Ann Example, 0500000000)',
    'Your package is currently being delivered by a Flash Express courier. (Ann Example)',
    'Out for delivery (示例某，有问题联系快递员13000000000, 13000000000)',
    'Physical delivery scheduled (示例某, 13000000000)',
    'Dispatched (Our executive Ann Example is on their way to deliver your package)',
    'Assigned to Ann Example (01000000000) for delivery.',
    'Our Deliver man (Ann Example(S 0000)-01000000000) has picked-up you order for Delivery',
    '【Example】J&T courierAnn ExampleDelivering，If there is any exception',
    'On Delivery | Ann Example sudah ditugaskan dan paket siap diantar',
    'В пути для доставки (Example Ann)',
    'Адресат по указанному адресу не найден (Example Ann, 900000000)',
    '快递员H12345+示例某已电话联系收货人确认派送事宜',
    '快件已由兔兔快递员示例某送达代收点暂存,取件地址:示例路1号,请及时取件。',
    '快件已由兔兔快递员示例镇-示例某13000000000送达菜鸟驿站暂存',
    '快件已由兔兔快递员示例某在菜鸟驿站暂存',
    '您的快件将由快递员示例某上门取件，联系电话：13000000000',
    '您的快件将由快递员于示例上门取件',
    '您的快件将由司机示例某上门取件，车牌号：示A00000',
    '揽收员示例某已取件(物流问题可先联系专属服务热线00000)',
    '的极兔小哥Ann-EXAMPLE.pcp正在派件，如有异常问题或需投诉请拨打网点电话:0000000000',
    '您的极兔小哥Ann Example已取件。如有异常问题或需投诉请拨打网点电话:0000000000',
    '开始承运（物流问题无需找商家，揽件人姓名：示例某，电话：13000000000）',
    '送货途中,送货人姓名:示例某,电话号码:***********',
    '【示例网点】已进行退件扫描，扫描人是【示例某】',
    '【示例市】已揽收，收件员是【示例某】',
    'En ruta de entrega (El mensajero de J&T Express AnnExample-ABC.pcp está en camino a tu domicilio.)',
    '【Ciudad】【ABC-Ejemplo.pdv】El mensajero de Express Persona Ejemplo Uno.pcp está en camino a tu domicilio.',
    'El mensajero de J&T Express Persona Ejemplo está en camino a tu domicilio.',
    'El mensajero de J&T Express 0000000000-ABC.pcp está en camino a tu domicilio.',
    'Pick-up (Your J&T Courier Ann Example Picked up。If there is any excption or complaint, please contact the network: 0000000000)',
    'The package has been given to Ann Example, and it is on the way for delivery',
    'The package was handed to Ann Example.. It is currently on the way for delivery',
    "First Mile Pickup: A courier has been assigned to pick up the goods. The courier's name is Ann Example, and contact information is 13000000000",
    'Created. Parcel created by Ann Example at AMS',
    "We missed you. Your driver Al won't be back today but we'll be back Wed 28 October with your parcel",
    'Your DPD driver Al has been delayed',
    'Your Example Shop order will be delivered today by Al, your DPD driver, between 10:14 and 11:14.',
    'Paket dibawa [SIGESIT - Ann Example]',
    'Your parcel has been processed at EXAMPLE Drop Point by Ann Example',
    'Your parcel is out for delivery by J&T Courier [Ann Example] [+61400000000]',
    'Your parcel is out for delivery by J&T Courier [Ann Example] []',
    'Out for delivery [Example Post Office] (Ann Example)',
    'El mensajero de J&T Express Ann Example (5500000000) está en camino para entregar tu envío',
    'En ruta de entrega (El mensajero de J&T Express Ann Example (5500000000) está en camino para entregar tu envío)',
    'Order has been assigned to (Ann Example-01000000000) for delivery',
    'Dispatch assigned to DA (DA：Ann Example, Tel：+00 000000000)',
    'Dispatch assigned to DA (DA：Ann Example)',
    'Barang anda telah melewati proses Penerimaan (inBag PID00000000) oleh : Ann Example di SPP CONTOH 00000',
    'Barang anda telah melewati proses Receiving (inBag PID00000000) oleh : Ann Example (000000000) di SPP CONTOH 00000',
    'Barang P0000000000000 anda telah melewati proses DeliveryRunsheet oleh Ann Example di KC CONTOH 00000 dan diterima oleh Budi Contoh (000000000)',
    'Barang anda selesai dikirim oleh Ann Example (000000000) dan diterima oleh Budi Contoh (DITERIMA KELUARGA)',
    'Proses pengantaran oleh kurir WAHANA Contoh Barat, Ann Example',
    '배달준비(집배원 홍길동 010-0000-0000)',
    '배달준비 (집배원 : 홍길동)',
    'Out for delivery (示例某)',
    '【示例网点】小件员【示例某】正在为您派件，联系电话【13000000000】',
    '快递员示例某已电话联系收货人确认派送事宜，如有其他需求可呼叫快递员。',
    '您的快件将由示例小哥示例某揽收',
    '快件交给示例某，今日将为您派送',
    '快件交给【示例某】，联系电话13000000000',
    '快件交给【示例某，联系电话：00000000000】，正在派送途中',
    '示例分部（029-00000000）示例某（13000000000） 已揽收',
    '快件已由示例二部示例某（13000000000）揽收',
    '【示例网点】的示例某已取件,物流问题请联系：0000-0000000为您解决',
    '【示例网点】的示例某（1300000****）已取件，如有疑问请联系网点',
    '【示例网点】的示例快递员已取件',
    '派件扫描 (示例某某, 13000000000)',
    'OUT FOR DELIVERY (ANN EXAMPLE)',
    'OUTBOUND SCANNED (Annexample)',
    'TASK ASSIGNED (Ann Example)',
    'Delivery task assigned (Ann Example)',
    'Received in Example Site, Pick-Up Courier is Ann Example',
    'The courier is Ann Example, Phone: 0000000000',
    'The courier is Ann Example, phone',
    'Received in 【Example Site】，Pick-Up Courier is【Ann Example】',
    'Received in【Example Site】，The pick-up is 【Ann Example】',
    'Receipt has been scanned, the scanner is Ann Example, the picker is Ann Example',
    'The parcel has been scanned, the dispatcher is @ann_example 0000000000, the dispatch phone number 000000000',
    '操作员 示例某 进行处理，订单已生成',
    'Teslim Alındı - Ann Example (Kendi)',
    'ASSENTE (Avvisato Ann Example 000 0000000)',
    'Documentation delivered to ANN EXAMPLE at ANC on 09MAY, 00:29 (3 pieces)',
    'Return handover (Ann Example)',
  ])('finds the courier in "%s"', (text) => {
    expect(hasPrivateDeliveryDetails(text)).toBe(true);
  });

  it.each([
    '快件交给菜鸟驿站（电话:0000-0000000），请及时领取',
    '快件交给丰巢（示例路）',
    '快件交给快递员，正在为您派送',
    'Will be delivered to your address by 18:00',
    'Will be delivered to your address by Friday',
    'Will be delivered to your address by tomorrow evening',
    'Will be delivered to your address by 24 December',
    'Will be delivered to your address by December 24',
    'Will be delivered to your address by our courier',
    'Delivered to the pickup point (Example Shop, 0500000000)',
    'With the courier for delivery',
    'Collection requested by the sender',
    'Collection requested by customer',
    'Collection assigned to driver',
    'Collected by customer',
    '【示例市】快件已到达 示例中转部',
    '快递小哥正在为您派送，请保持电话畅通',
    'The courier is on their way',
    'The courier is on the road, please call 0500000000',
    'Out for delivery (Example Town)',
    'Your parcel is being delivered by Flash Express.',
    'Our executive is on the way to deliver your package',
    'Отправление передано курьеру для доставки (Example Town)',
    'On Delivery | Kurir sudah ditugaskan',
    '丹鸟速递快递员正在为您派送，物流问题无需找商家或平台',
    '正在为您寻找更合适的快递员，如有疑问请联系【示例站】',
    '您的快件将由快递员上门取件',
    '快递员已送达代收点',
    '快递员于12:00送达',
    '快递员已于10:20:30电话联系您，此单为生鲜快件，后续会依据电话沟通内容进行操作',
    '您的订单已被收件员揽收,【示例经营分部】库存中',
    '快件已送达代收点，业务员电话：13000000000',
    'El mensajero de J&T Express está en camino a tu domicilio.',
    'Your J&T courier picked up the parcel',
    'Package was handed to the courier, it is on the way',
    'The package has been given to our local partner, and it is on the way',
    'The parcel was not yet handed over to GLS.',
    'The shipment has been created by the sender',
    "We missed you. Your driver won't be back today but you can still rearrange your delivery.",
    'Your DPD driver has been delayed',
    'Your order will be delivered today by your DPD driver',
    'Parcel created by sender',
    'Package has been handed to delivery partner, it is on the way',
    '快递员明天上门取件',
    '快递员因天气原因未能送达',
    '快递员预计今日送达',
    'El mensajero de J&T Express ya está en camino',
    'Your J&T courier already Picked up the parcel',
    'Paket dibawa [SIGESIT]',
    'Your parcel has been processed at EXAMPLE Drop Point',
    'Your parcel is out for delivery by J&T Courier [] []',
    'Out for delivery [Example Post Office]',
    'El mensajero de J&T Express (5500000000) está en camino para entregar tu envío',
    'Order has been assigned to a rider for delivery',
    'Dispatch assigned to DA (DA：, Tel：+00 000000000)',
    'Dispatch task assigned to DA.',
    'Barang anda telah melewati proses Penerimaan di loket : BLOK 5',
    'Paket dalam proses pengiriman oleh kurir',
    'Proses pengantaran oleh kurir',
    'Barang sedang dalam proses pemeriksaan oleh petugas Bea Cukai',
    'Paket telah dikirim oleh penjual',
    'Paket dalam proses pengiriman oleh JNE',
    'Barang telah melewati proses sortir oleh petugas',
    '배달준비(집배원 방문 예정)',
    'Out for delivery (派送中)',
    '小件员正在为您派件',
    '快递员多次电话联系收货人',
    '您的快件将由示例小哥揽收',
    '快件交给快递员，今日将为您派送',
    '快件交给示例驿站，今日将为您派送',
    '示例营业部（13000000000）已揽收',
    'Out for delivery [Example Post Office] (+66 2000 0000)',
    '【示例网点】的快递员已取件',
    '快递员已将快件在菜鸟驿站暂存',
    'Your courier is on the way, phone us with any question',
    '【示例网点】的快件已揽收',
    '【示例市】您的包裹已取件',
    'Out for delivery (On the way)',
    'OUT FOR DELIVERY',
    'DELIVERY EXCEPTION (APARTMENT ENTRY FAILED)',
    'ORDER SORTED (EXAMPLE HUB)',
    'Received in Example Site, the pick-up is scheduled for tomorrow',
    'Your pick-up is ready',
    'Pick-up courier is on the way',
    'Teslim Alındı',
    'ASSENTE (Avvisato il destinatario)',
    'ASSENTE (Avvisato)',
    'Documentation delivered to the consignee',
    'Return handover',
  ])('finds no courier in "%s"', (text) => {
    expect(hasPrivateDeliveryDetails(text)).toBe(false);
  });

  it.each([
    ['Arrangements Made - please see clients full address : UNIT 0 EXAMPLE STREET', true],
    ['Arrangements Made - address of the client changed', false],
    ['Delivery Attempt: 1 Example St', true],
    ['Delivery Attempt: 12B-3 Example Street', true],
    ['Picked Up Example Shop Inc.,Sample Sender 1 Rue Exemple SHELBYVILLE PQ A0A0A0', true],
    ['Delivery Attempt: Consignee Not Available', false],
    ['Delivery Attempt: 1 of 3', false],
    ['Delivery Attempt: 2 attempts made', false],
    ['Delivery Attempt', false],
    ['Picked Up', false],
    ['Picked Up by the carrier', false],
  ])('finds the street in "%s": %s', (text, found) => {
    expect(hasPrivateDeliveryDetails(text)).toBe(found);
  });

  it.each([
    'Delivery attempt failed [Recipient not at home]',
    'Arrived at the distribution center of the recipient\'s (or transit) country',
    'Email alert for the addressee - consignment delivery date',
    'Order triggered by recipient: Forward',
    'Submitted to courier: Sample Couriers',
    'Handover item to delivery agent (inbound)',
    'Delivery instructions - Rescheduled',
    'The recipient has selected a new delivery address: Packstation',
    'Neue Zustellanschrift: Packstation',
    'O entregador [EXEMPLOPOLIS] [F EXP-SP], B****o está enviando a encomenda',
    'Seu entregador A****s retirou a encomenda',
    'Recibido por el mensajero(Se ha recibido por el mensajero.)',
    'Mensajero de entrega asignado.',
    'Reason: consignee address incomplete',
    'Recipient: N/A',
    '快递员正在为您派送',
    '准备分配快递员【如有问题请拨打客服】',
    '如有疑问请联系快递员（电话:）',
    '签收人【本人】',
  ])('finds no detail behind the label in "%s"', (text) => {
    expect(hasPrivateDeliveryDetails(text)).toBe(false);
  });

  it.each([
    'Exampletown Ohio 00000, Delivery in progress',
    'Exampletown 0000 Delivery in progress',
    'Example Falls New Mexico 00000-0000, Delivery in progress',
    'Example Road New Brunswick A0A0A0, Delivery in progress',
    'Exampletown Ohio 00000, Accepted at logistics carrier Regional Destination Facility',
    'Exampletown Ohio 00000, Arrive at the last mile sorting and distribution center',
    'Exampletown Ohio 00000, Leaving the sorting center',
    'Exampletown, South Carolina, 00000 Leaving the sorting center',
    'Exampletown, South Carolina, 00000 Accepted at logistics carrier Regional Destination Facility',
    'Parcel arrived at the local delivery station, serving Exampletown,AB1 2CD,GB',
    'Parcel arrived at the local delivery station, serving Exampletown,00000.',
    'Parcel arrived at the local delivery station, serving Exampletown,A00AA00,Example.',
    'Parcel arrived at the local delivery station, serving Exampletown,00-000,ALL.',
    'Arrived at the delivery station Exampletown,Examplearea,0000-000',
    'Arrived at the delivery station Exampletown,00000',
    'Arrived at the delivery station Exampletown,ALL,AB1 2CD.',
    'delivery, Exampletown,00000-0000 MI,USA',
    'Example-ku Exampletown1-02-03 0000000 Arrived at the facility',
  ])('finds the postcode of the recipient in "%s"', (text) => {
    expect(hasPrivateDeliveryDetails(text)).toBe(true);
  });

  it.each([
    'Delivery in progress',
    'Exampletown Ohio, Delivery in progress',
    'Exampletown, OH 00000',
    'Exampletown Ohio 00000, Departed USPS Regional Facility',
    'Arrived at facility 00000, Exampletown',
    'Parcel 1 of 2, delivery in progress',
    'Out for delivery, call 03-0000-0000',
    'Arrived on 2026-03-02 0800, Example Hub',
    'Parcel arrived at the local delivery station, serving Exampletown,GB',
    'Arrived at the delivery station',
    'Arrived at the delivery station Exampletown,Examplearea',
    'A new hub serving Exampletown, 2026 the year it opens',
    'Out for delivery, Exampletown, MI, USA',
    'Exampletown, South Carolina, 00000 Departed USPS Regional Facility',
  ])('finds no postcode of the recipient in "%s"', (text) => {
    expect(hasPrivateDeliveryDetails(text)).toBe(false);
  });

  it.each([
    'Your package is on the shelf. Manager: 【Example】, phone: 【77000000000】, address: 【Example Street 1】',
    'Manager: Example Person',
  ])('finds the manager of the branch in "%s"', (text) => {
    expect(hasPrivateDeliveryDetails(text)).toBe(true);
  });

  it.each([
    'Your package is on the shelf. Manager: 【】, phone: 【】, address: 【Example Street 1】',
    'Manager: 77000000000',
    'Handed to the branch manager',
  ])('finds no manager in "%s"', (text) => {
    expect(hasPrivateDeliveryDetails(text)).toBe(false);
  });

  it.each(['NY, 00000', 'NY, 00000-0000', 'BE, 0000', 'NSW, 0000', 'US, 00000, Shipment information sent to FedEx'])(
    'finds a postcode nobody can tell from the recipient\'s in "%s"', (text) => {
      expect(hasPrivateDeliveryDetails(text)).toBe(true);
    });

  it.each(['Berlin', 'NY', 'EXAMPLETOWN, NY 00000', 'Exampletown, 00000', 'CN 000000', 'FR0000', 'US, 00000, Arrived at Example Hub'])(
    'leaves the place or words "%s"', (text) => {
      expect(hasPrivateDeliveryDetails(text)).toBe(false);
    });

  it('tells a code from a name or a door number', () => {
    for (const text of ['Out for delivery, PIN 4821', '快件已到达驿站，取件码：12-3-4567', 'Code de retrait 4821', 'Abholcode 123456']) {
      expect(holdsCollectionCode(text), text).toBe(true);
    }
    for (const text of ['Signed for by A. EXAMPLE', 'Door number 12', 'Loaded on vehicle (Gate code 0000)', 'Livré escalier 3, porte 12', 'Delivered']) {
      expect(holdsCollectionCode(text), text).toBe(false);
    }
  });
});
