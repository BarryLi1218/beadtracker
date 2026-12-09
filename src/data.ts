import Dexie, { type Table } from 'dexie'

export type StockAccuracy = 'exact' | 'estimated'
export type MovementType = 'opening' | 'receipt' | 'adjustment' | 'consumption'
export type WorkStatus = 'planned' | 'in_progress' | 'completed' | 'cancelled'

export interface Brand { id: string; name: string; createdAt: string }
export interface Color { id: string; brandId: string; code: string; name: string; hex: string; safetyStock: number; accuracy: StockAccuracy; createdAt: string }
export interface InventoryMovement { id: string; colorId: string; type: MovementType; quantityDelta: number; occurredAt: string; reason: string; sourceId?: string }
export interface PurchaseOrder { id: string; orderedAt: string; note: string; status: 'recorded' | 'partial' | 'received' }
export interface PurchaseLine { id: string; orderId: string; colorId: string; orderedQuantity: number; unitPrice: number | null }
export interface Receipt { id: string; receivedAt: string; note: string }
export interface ReceiptLine { id: string; receiptId: string; purchaseLineId: string | null; colorId: string; actualQuantity: number }
export interface Chart { id: string; name: string; createdAt: string }
export interface ChartEstimate { id: string; chartId: string; colorId: string; estimatedQuantity: number }
export interface Work { id: string; chartId: string; name: string; status: WorkStatus; startedAt: string | null; completedAt: string | null }
export interface WorkUsage { id: string; workId: string; colorId: string; plannedQuantity: number; actualQuantity: number | null }
export interface Reservation { id: string; workId: string; colorId: string; quantity: number }
export interface RestockItem { id: string; colorId: string; quantity: number; updatedAt: string }

class BeadDatabase extends Dexie {
  brands!: Table<Brand, string>
  colors!: Table<Color, string>
  movements!: Table<InventoryMovement, string>
  purchaseOrders!: Table<PurchaseOrder, string>
  purchaseLines!: Table<PurchaseLine, string>
  receipts!: Table<Receipt, string>
  receiptLines!: Table<ReceiptLine, string>
  charts!: Table<Chart, string>
  chartEstimates!: Table<ChartEstimate, string>
  works!: Table<Work, string>
  workUsages!: Table<WorkUsage, string>
  reservations!: Table<Reservation, string>
  restockItems!: Table<RestockItem, string>

  constructor() {
    super('BeadTracker')
    this.version(1).stores({
      brands: 'id,&name',
      colors: 'id,[brandId+code],brandId,code,name',
      movements: 'id,colorId,occurredAt,type,sourceId',
      purchaseOrders: 'id,orderedAt,status',
      purchaseLines: 'id,orderId,colorId',
      receipts: 'id,receivedAt',
      receiptLines: 'id,receiptId,purchaseLineId,colorId',
      charts: 'id,createdAt,name',
      chartEstimates: 'id,chartId,colorId',
      works: 'id,chartId,status,startedAt',
      workUsages: 'id,workId,colorId',
      reservations: 'id,workId,colorId',
      restockItems: 'id,&colorId',
    })
  }
}

export const db = new BeadDatabase()
const id = () => crypto.randomUUID()
const now = () => new Date().toISOString()

export interface InventoryRow extends Color {
  brandName: string
  onHand: number
  reserved: number
  available: number
  suggestedRestock: number
}

export async function getInventory(): Promise<InventoryRow[]> {
  const [colors, brands, movements, reservations] = await Promise.all([
    db.colors.toArray(), db.brands.toArray(), db.movements.toArray(), db.reservations.toArray(),
  ])
  const brandMap = new Map(brands.map((brand) => [brand.id, brand.name]))
  return colors.map((color) => {
    const onHand = movements.filter((item) => item.colorId === color.id).reduce((sum, item) => sum + item.quantityDelta, 0)
    const reserved = reservations.filter((item) => item.colorId === color.id).reduce((sum, item) => sum + item.quantity, 0)
    const available = onHand - reserved
    return { ...color, brandName: brandMap.get(color.brandId) ?? '未命名品牌', onHand, reserved, available, suggestedRestock: Math.max(0, color.safetyStock - available) }
  }).sort((a, b) => a.brandName.localeCompare(b.brandName, 'zh-CN') || a.code.localeCompare(b.code, 'zh-CN'))
}

export async function addColor(input: { brandName: string; code: string; name: string; hex: string; opening: number; safetyStock: number; accuracy: StockAccuracy }) {
  const brandName = input.brandName.trim()
  const code = input.code.trim().toUpperCase()
  if (!brandName || !code) throw new Error('请填写品牌和颜色编号。')
  if (!Number.isInteger(input.opening) || !Number.isInteger(input.safetyStock) || input.opening < 0 || input.safetyStock < 0) throw new Error('库存和安全库存需为大于或等于 0 的整数。')
  await db.transaction('rw', db.brands, db.colors, db.movements, async () => {
    let brand = await db.brands.where('name').equals(brandName).first()
    if (!brand) {
      brand = { id: id(), name: brandName, createdAt: now() }
      await db.brands.add(brand)
    }
    const exists = await db.colors.where('[brandId+code]').equals([brand.id, code]).first()
    if (exists) throw new Error(`${brandName} 已有颜色编号 ${code}。`)
    const color: Color = { id: id(), brandId: brand.id, code, name: input.name.trim() || code, hex: input.hex, safetyStock: input.safetyStock, accuracy: input.accuracy, createdAt: now() }
    await db.colors.add(color)
    if (input.opening > 0) await db.movements.add({ id: id(), colorId: color.id, type: 'opening', quantityDelta: input.opening, occurredAt: now(), reason: '首次盘点' })
  })
}

export async function updateColor(colorId: string, patch: Pick<Color, 'name' | 'hex' | 'safetyStock' | 'accuracy'>) {
  if (!Number.isInteger(patch.safetyStock) || patch.safetyStock < 0) throw new Error('安全库存需为大于或等于 0 的整数。')
  await db.colors.update(colorId, patch)
}

export async function adjustStock(colorId: string, quantity: number, reason: string) {
  if (!Number.isInteger(quantity) || quantity === 0) throw new Error('调整数量需为非零整数。')
  const inventory = await getInventory()
  const color = inventory.find((row) => row.id === colorId)
  if (!color) throw new Error('找不到这个颜色。')
  if (color.onHand + quantity < 0) throw new Error('调整后库存不能小于 0。')
  if (color.onHand + quantity < color.reserved) throw new Error('库存调整不能低于作品预留数量。')
  await db.movements.add({ id: id(), colorId, type: 'adjustment', quantityDelta: quantity, occurredAt: now(), reason: reason.trim() || '手动调整' })
}

export async function createPurchase(input: { orderedAt: string; note: string; lines: { colorId: string; quantity: number; unitPrice: number | null }[] }) {
  const lines = input.lines.filter((line) => line.colorId)
  if (!lines.length) throw new Error('请至少添加一种颜色。')
  if (lines.some((line) => !Number.isInteger(line.quantity) || line.quantity < 1 || (line.unitPrice !== null && line.unitPrice < 0))) throw new Error('采购数量必须为正整数，单价不能小于 0。')
  const orderId = id()
  await db.transaction('rw', db.purchaseOrders, db.purchaseLines, async () => {
    await db.purchaseOrders.add({ id: orderId, orderedAt: input.orderedAt || now().slice(0, 10), note: input.note.trim(), status: 'recorded' })
    await db.purchaseLines.bulkAdd(lines.map((line) => ({ id: id(), orderId, colorId: line.colorId, orderedQuantity: line.quantity, unitPrice: line.unitPrice })))
  })
}

export interface PurchaseLineView extends PurchaseLine {
  orderDate: string
  colorLabel: string
  receivedQuantity: number
  outstanding: number
}

export async function getPurchaseLines(): Promise<PurchaseLineView[]> {
  const [lines, orders, colors, receipts] = await Promise.all([db.purchaseLines.toArray(), db.purchaseOrders.toArray(), db.colors.toArray(), db.receiptLines.toArray()])
  const orderMap = new Map(orders.map((order) => [order.id, order]))
  const colorMap = new Map(colors.map((color) => [color.id, color]))
  return lines.map((line) => {
    const receivedQuantity = receipts.filter((receipt) => receipt.purchaseLineId === line.id).reduce((sum, receipt) => sum + receipt.actualQuantity, 0)
    const color = colorMap.get(line.colorId)
    return { ...line, orderDate: orderMap.get(line.orderId)?.orderedAt ?? '', colorLabel: color ? `${color.code} ${color.name}` : '已删除颜色', receivedQuantity, outstanding: Math.max(0, line.orderedQuantity - receivedQuantity) }
  }).sort((a, b) => b.orderDate.localeCompare(a.orderDate))
}

export async function createReceipt(input: { receivedAt: string; note: string; lines: { colorId: string; quantity: number; purchaseLineId: string | null }[] }) {
  const lines = input.lines.filter((line) => line.colorId)
  if (!lines.length || lines.some((line) => !Number.isInteger(line.quantity) || line.quantity < 1)) throw new Error('请填写每种颜色的实际到货数量。')
  const receiptId = id()
  await db.transaction('rw', db.receipts, db.receiptLines, db.movements, db.purchaseOrders, db.purchaseLines, async () => {
    await db.receipts.add({ id: receiptId, receivedAt: input.receivedAt || now().slice(0, 10), note: input.note.trim() })
    for (const line of lines) {
      if (!await db.colors.get(line.colorId)) throw new Error('到货明细中包含不存在的颜色。')
      if (line.purchaseLineId) {
        const purchaseLine = await db.purchaseLines.get(line.purchaseLineId)
        if (!purchaseLine || purchaseLine.colorId !== line.colorId) throw new Error('采购明细与颜色不匹配。')
      }
      await db.receiptLines.add({ id: id(), receiptId, colorId: line.colorId, purchaseLineId: line.purchaseLineId, actualQuantity: line.quantity })
      await db.movements.add({ id: id(), colorId: line.colorId, type: 'receipt', quantityDelta: line.quantity, occurredAt: `${input.receivedAt || now().slice(0, 10)}T12:00:00.000Z`, reason: '实际到货', sourceId: receiptId })
    }
    const orders = await db.purchaseOrders.toArray()
    const receiptRows = await db.receiptLines.toArray()
    const purchaseLines = await db.purchaseLines.toArray()
    for (const order of orders) {
      const orderLines = purchaseLines.filter((line) => line.orderId === order.id)
      const hasReceipts = orderLines.some((line) => receiptRows.some((row) => row.purchaseLineId === line.id))
      const allReceived = orderLines.every((line) => receiptRows.filter((row) => row.purchaseLineId === line.id).reduce((sum, row) => sum + row.actualQuantity, 0) >= line.orderedQuantity)
      await db.purchaseOrders.update(order.id, { status: allReceived ? 'received' : hasReceipts ? 'partial' : 'recorded' })
    }
  })
}

export async function setRestock(colorId: string, quantity: number) {
  if (!Number.isInteger(quantity) || quantity < 0) throw new Error('补货数量需为大于或等于 0 的整数。')
  const current = await db.restockItems.where('colorId').equals(colorId).first()
  if (quantity === 0) {
    if (current) await db.restockItems.delete(current.id)
  } else if (current) {
    await db.restockItems.update(current.id, { quantity, updatedAt: now() })
  } else {
    await db.restockItems.add({ id: id(), colorId, quantity, updatedAt: now() })
  }
}

export async function createChart(name: string, lines: { colorId: string; quantity: number }[]) {
  if (!name.trim()) throw new Error('请填写作品或图纸名称。')
  const filtered = lines.filter((line) => line.colorId && line.quantity > 0)
  if (!filtered.length || filtered.some((line) => !Number.isInteger(line.quantity))) throw new Error('请录入至少一种颜色的正整数用量。')
  const grouped = [...filtered.reduce((map, line) => map.set(line.colorId, (map.get(line.colorId) ?? 0) + line.quantity), new Map<string, number>())]
  if (grouped.some(([, quantity]) => !Number.isSafeInteger(quantity))) throw new Error('合并后的颜色用量超出可支持范围。')
  for (const [colorId] of grouped) if (!await db.colors.get(colorId)) throw new Error('图纸用量中包含不存在的颜色。')
  const chartId = id()
  await db.transaction('rw', db.charts, db.chartEstimates, async () => {
    await db.charts.add({ id: chartId, name: name.trim(), createdAt: now() })
    await db.chartEstimates.bulkAdd(grouped.map(([colorId, quantity]) => ({ id: id(), chartId, colorId, estimatedQuantity: quantity })))
  })
}

export async function createWork(chartId: string, name: string) {
  const chart = await db.charts.get(chartId)
  if (!chart) throw new Error('找不到这张图纸。')
  const estimates = await db.chartEstimates.where('chartId').equals(chartId).toArray()
  const workId = id()
  await db.transaction('rw', db.works, db.workUsages, async () => {
    await db.works.add({ id: workId, chartId, name: name.trim() || chart.name, status: 'planned', startedAt: null, completedAt: null })
    await db.workUsages.bulkAdd(estimates.map((line) => ({ id: id(), workId, colorId: line.colorId, plannedQuantity: line.estimatedQuantity, actualQuantity: null })))
  })
}

export async function startWork(workId: string) {
  const work = await db.works.get(workId)
  if (!work || work.status !== 'planned') throw new Error('只有待制作作品可以开始。')
  const usages = await db.workUsages.where('workId').equals(workId).toArray()
  const inventory = await getInventory()
  const missing = usages.flatMap((usage) => {
    const color = inventory.find((row) => row.id === usage.colorId)
    return !color || color.available < usage.plannedQuantity ? [`${color?.code ?? '未知颜色'} 还差 ${usage.plannedQuantity - (color?.available ?? 0)} 颗`] : []
  })
  if (missing.length) throw new Error(`可用库存不足：${missing.join('、')}`)
  await db.transaction('rw', db.works, db.reservations, async () => {
    await db.reservations.bulkAdd(usages.map((usage) => ({ id: id(), workId, colorId: usage.colorId, quantity: usage.plannedQuantity })))
    await db.works.update(workId, { status: 'in_progress', startedAt: now() })
  })
}

export async function settleWork(workId: string, actuals: { usageId: string; quantity: number }[], cancelled = false) {
  const work = await db.works.get(workId)
  if (!work || work.status !== 'in_progress') throw new Error('这个作品当前不能结算。')
  const usages = await db.workUsages.where('workId').equals(workId).toArray()
  if (actuals.some((item) => !Number.isInteger(item.quantity) || item.quantity < 0)) throw new Error('实际消耗需为大于或等于 0 的整数。')
  const stock = await getInventory()
  for (const actual of actuals) {
    const usage = usages.find((item) => item.id === actual.usageId)
    const color = usage && stock.find((item) => item.id === usage.colorId)
    if (usage && color && actual.quantity > color.onHand) throw new Error(`${color.code} 当前库存不足以登记 ${actual.quantity} 颗消耗，请先校准库存。`)
  }
  const timestamp = now()
  await db.transaction('rw', db.workUsages, db.movements, db.reservations, db.works, async () => {
    for (const usage of usages) {
      const quantity = actuals.find((item) => item.usageId === usage.id)?.quantity ?? usage.plannedQuantity
      await db.workUsages.update(usage.id, { actualQuantity: quantity })
      if (quantity > 0) await db.movements.add({ id: id(), colorId: usage.colorId, type: 'consumption', quantityDelta: -quantity, occurredAt: timestamp, reason: cancelled ? '取消作品：已消耗' : '作品实际消耗', sourceId: workId })
    }
    await db.reservations.where('workId').equals(workId).delete()
    await db.works.update(workId, { status: cancelled ? 'cancelled' : 'completed', completedAt: timestamp })
  })
}

export interface WorkView extends Work {
  totalPlanned: number
  usages: (WorkUsage & { label: string })[]
}

export async function getWorks(): Promise<WorkView[]> {
  const [works, usages, colors] = await Promise.all([db.works.toArray(), db.workUsages.toArray(), db.colors.toArray()])
  const colorMap = new Map(colors.map((color) => [color.id, color]))
  return works.map((work) => {
    const lines = usages.filter((usage) => usage.workId === work.id).map((usage) => ({ ...usage, label: `${colorMap.get(usage.colorId)?.code ?? '?'} ${colorMap.get(usage.colorId)?.name ?? '颜色已删除'}` }))
    return { ...work, totalPlanned: lines.reduce((sum, line) => sum + line.plannedQuantity, 0), usages: lines }
  }).sort((a, b) => (b.startedAt ?? b.completedAt ?? '').localeCompare(a.startedAt ?? a.completedAt ?? ''))
}

export interface BackupData {
  schemaVersion: 1
  app: 'BeadTracker'
  exportedAt: string
  tables: Record<string, unknown[]>
}

const backupTables = ['brands', 'colors', 'movements', 'purchaseOrders', 'purchaseLines', 'receipts', 'receiptLines', 'charts', 'chartEstimates', 'works', 'workUsages', 'reservations', 'restockItems'] as const

export async function exportBackup(): Promise<BackupData> {
  const tables: Record<string, unknown[]> = {}
  for (const tableName of backupTables) tables[tableName] = await db.table(tableName).toArray()
  return { schemaVersion: 1, app: 'BeadTracker', exportedAt: now(), tables }
}

function validateBackup(value: unknown): asserts value is BackupData {
  if (!value || typeof value !== 'object') throw new Error('备份文件格式不正确。')
  const backup = value as Partial<BackupData>
  if (backup.app !== 'BeadTracker' || backup.schemaVersion !== 1 || !backup.tables || typeof backup.tables !== 'object') throw new Error('不支持此备份文件版本。')
  for (const name of backupTables) if (!Array.isArray(backup.tables[name])) throw new Error(`备份缺少“${name}”数据。`)
  const rows = backup.tables
  const brands = rows.brands as Brand[]
  const colors = rows.colors as Color[]
  const orders = rows.purchaseOrders as PurchaseOrder[]
  const purchaseLines = rows.purchaseLines as PurchaseLine[]
  const receipts = rows.receipts as Receipt[]
  const receiptLines = rows.receiptLines as ReceiptLine[]
  const charts = rows.charts as Chart[]
  const estimates = rows.chartEstimates as ChartEstimate[]
  const works = rows.works as Work[]
  const usages = rows.workUsages as WorkUsage[]
  const reservations = rows.reservations as Reservation[]
  const restock = rows.restockItems as RestockItem[]
  const idsFor = (items: { id: string }[]) => new Set(items.map((item) => item.id))
  const uniqueIds = (items: { id: string }[]) => items.length === idsFor(items).size && items.every((item) => typeof item.id === 'string' && item.id.length > 0)
  if (backupTables.some((name) => !uniqueIds(rows[name] as { id: string }[]))) throw new Error('备份中存在缺失或重复的数据编号。')
  const brandIds = idsFor(brands), colorIds = idsFor(colors), orderIds = idsFor(orders), purchaseIds = idsFor(purchaseLines), receiptIds = idsFor(receipts), chartIds = idsFor(charts), workIds = idsFor(works)
  if (colors.some((item) => !brandIds.has(item.brandId) || !item.code || !Number.isInteger(item.safetyStock) || item.safetyStock < 0)) throw new Error('备份中的颜色数据不完整。')
  if ((rows.movements as InventoryMovement[]).some((item) => !colorIds.has(item.colorId) || !Number.isInteger(item.quantityDelta))) throw new Error('备份中的库存流水数据无效。')
  if (purchaseLines.some((item) => !orderIds.has(item.orderId) || !colorIds.has(item.colorId) || !Number.isInteger(item.orderedQuantity) || item.orderedQuantity < 1)) throw new Error('备份中的采购明细引用无效。')
  if (receiptLines.some((item) => !receiptIds.has(item.receiptId) || !colorIds.has(item.colorId) || (item.purchaseLineId && !purchaseIds.has(item.purchaseLineId)) || !Number.isInteger(item.actualQuantity) || item.actualQuantity < 1)) throw new Error('备份中的到货明细引用无效。')
  if (estimates.some((item) => !chartIds.has(item.chartId) || !colorIds.has(item.colorId))) throw new Error('备份中的图纸用量引用无效。')
  if (usages.some((item) => !workIds.has(item.workId) || !colorIds.has(item.colorId))) throw new Error('备份中的作品用量引用无效。')
  if (reservations.some((item) => !workIds.has(item.workId) || !colorIds.has(item.colorId))) throw new Error('备份中的预留记录引用无效。')
  if (restock.some((item) => !colorIds.has(item.colorId) || !Number.isInteger(item.quantity) || item.quantity < 1)) throw new Error('备份中的待采购数量无效。')
}

export async function importBackup(value: unknown) {
  validateBackup(value)
  const backup = value as BackupData
  await db.transaction('rw', backupTables.map((name) => db.table(name)), async () => {
    for (const name of backupTables) await db.table(name).clear()
    for (const name of backupTables) await db.table(name).bulkAdd(backup.tables[name])
  })
}
