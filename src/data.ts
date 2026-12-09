import Dexie, { type Table } from 'dexie'

const ranges: [string, number][] = [
  ['A', 26], ['B', 32], ['C', 39], ['D', 26], ['E', 24], ['F', 25], ['G', 21], ['H', 23], ['M', 15],
]

export const COLOR_CODES = ranges.flatMap(([letter, count]) =>
  Array.from({ length: count }, (_, index) => `${letter}${index + 1}`),
)
export const HIGH_CAPACITY_CODES = new Set(['H2', 'H7'])
export const BAG_CAPACITY = 1000
export const SMALL_BOTTLE_CAPACITY = 1000
export const bottleCapacityFor = (code: string) => HIGH_CAPACITY_CODES.has(code) ? 5000 : SMALL_BOTTLE_CAPACITY
export const LOW_STOCK_THRESHOLD = 1000

export interface InventoryStock {
  code: string
  bottleQuantity: number
  bottleCapacity: number
  bagCount: number
  pendingBagCount: number
  updatedAt: string
}

export interface InventoryRow extends InventoryStock {
  bagQuantity: number
  total: number
  isLow: boolean
  isEmpty: boolean
}

const legacyStores: Record<string, string> = {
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
}

class BeadDatabase extends Dexie {
  inventoryStocks!: Table<InventoryStock, string>

  constructor() {
    super('BeadTracker')
    this.version(1).stores(legacyStores)
    this.version(2).stores({ ...legacyStores, inventoryStocks: 'code' }).upgrade(async (transaction) => {
      const [colors, movements] = await Promise.all([
        transaction.table('colors').toArray() as Promise<{ id: string; code: string }[]>,
        transaction.table('movements').toArray() as Promise<{ colorId: string; quantityDelta: number }[]>,
      ])
      const codeByColorId = new Map(colors.map((color) => [color.id, color.code.toUpperCase()]))
      const totals = new Map<string, number>()
      for (const movement of movements) {
        const code = codeByColorId.get(movement.colorId)
        if (code && COLOR_CODES.includes(code)) totals.set(code, (totals.get(code) ?? 0) + movement.quantityDelta)
      }
      const migrated = COLOR_CODES.map((code) => {
        const total = Math.max(0, Math.round(totals.get(code) ?? 0))
        return {
          code,
          bottleQuantity: total % BAG_CAPACITY,
          bottleCapacity: bottleCapacityFor(code),
          bagCount: Math.floor(total / BAG_CAPACITY),
          pendingBagCount: 0,
          updatedAt: new Date().toISOString(),
        }
      })
      await transaction.table('inventoryStocks').bulkAdd(migrated)
    })
    this.version(3).stores({ ...legacyStores, inventoryStocks: 'code' }).upgrade(async (transaction) => {
      const table = transaction.table('inventoryStocks')
      const existing = await table.toArray() as InventoryStock[]
      const isCompletelyBlank = existing.length === COLOR_CODES.length && existing.every((stock) =>
        stock.bottleQuantity === 0 && stock.bagCount === 0 && (stock.pendingBagCount ?? 0) === 0,
      )
      if (isCompletelyBlank) {
        await table.bulkPut(existing.map((stock) => ({
          ...stock,
          bottleQuantity: stock.bottleCapacity,
          bagCount: 0,
          pendingBagCount: 0,
          updatedAt: new Date().toISOString(),
        })))
      }
    })
    this.version(4).stores({ ...legacyStores, inventoryStocks: 'code' }).upgrade(async (transaction) => {
      const table = transaction.table('inventoryStocks')
      const existing = await table.toArray() as InventoryStock[]
      await table.bulkPut(existing.map((stock) => {
        const bottleCapacity = bottleCapacityFor(stock.code)
        return {
          ...stock,
          bottleCapacity,
          bottleQuantity: Math.min(stock.bottleQuantity, bottleCapacity),
          updatedAt: new Date().toISOString(),
        }
      }))
    })
  }
}

export const db = new BeadDatabase()

async function ensureCatalog() {
  await db.transaction('rw', db.inventoryStocks, async () => {
    const existing = new Set(await db.inventoryStocks.toCollection().primaryKeys() as string[])
    const missing = COLOR_CODES.filter((code) => !existing.has(code)).map((code) => ({
      code,
      bottleQuantity: bottleCapacityFor(code),
      bottleCapacity: bottleCapacityFor(code),
      bagCount: 0,
      pendingBagCount: 0,
      updatedAt: new Date().toISOString(),
    }))
    if (missing.length) await db.inventoryStocks.bulkAdd(missing)
  })
}

export async function getInventory(): Promise<InventoryRow[]> {
  await ensureCatalog()
  const stocks = await db.inventoryStocks.toArray()
  const byCode = new Map(stocks.map((stock) => [stock.code, stock]))
  return COLOR_CODES.map((code) => {
    const stock = byCode.get(code)!
    const bagQuantity = stock.bagCount * BAG_CAPACITY
    const total = stock.bottleQuantity + bagQuantity
    return {
      ...stock,
      pendingBagCount: stock.pendingBagCount ?? 0,
      bagQuantity,
      total,
      isLow: total > 0 && total < LOW_STOCK_THRESHOLD,
      isEmpty: total === 0,
    }
  })
}

export type StockInput = Pick<InventoryStock, 'code' | 'bottleQuantity' | 'bagCount' | 'pendingBagCount'> & { bottleCapacity?: number }

function validateStock(input: StockInput): InventoryStock {
  if (!COLOR_CODES.includes(input.code)) throw new Error('找不到这个颜色编号。')
  if (!Number.isSafeInteger(input.bottleQuantity) || input.bottleQuantity < 0) throw new Error('瓶内数量必须填写大于或等于 0 的整数。')
  if (!Number.isSafeInteger(input.bagCount) || input.bagCount < 0) throw new Error('小袋数量必须填写大于或等于 0 的整数。')
  if (!Number.isSafeInteger(input.pendingBagCount) || input.pendingBagCount < 0) throw new Error('待补小袋数量必须填写大于或等于 0 的整数。')
  const bottleCapacity = bottleCapacityFor(input.code)
  if (input.bottleQuantity > bottleCapacity) throw new Error(`${input.code} 瓶内数量不能超过容量 ${bottleCapacity} 颗。`)
  return { ...input, bottleCapacity, updatedAt: new Date().toISOString() }
}

export async function saveStocks(inputs: StockInput[]) {
  const records = inputs.map(validateStock)
  await db.transaction('rw', db.inventoryStocks, async () => {
    await db.inventoryStocks.bulkPut(records)
  })
}

export async function saveStock(input: StockInput) {
  await saveStocks([input])
}

export async function receivePendingBags(code: string) {
  const row = (await getInventory()).find((item) => item.code === code)
  if (!row) throw new Error('找不到这个颜色编号。')
  if (row.pendingBagCount < 1) throw new Error('待补数量为 0。')
  await saveStock({
    code,
    bottleQuantity: row.bottleQuantity,
    bagCount: row.bagCount + row.pendingBagCount,
    pendingBagCount: 0,
  })
}

export async function receiveAllPendingBags() {
  const rows = await getInventory()
  const pending = rows.filter((row) => row.pendingBagCount > 0)
  if (!pending.length) return 0
  await saveStocks(pending.map((row) => ({
    code: row.code,
    bottleQuantity: row.bottleQuantity,
    bagCount: row.bagCount + row.pendingBagCount,
    pendingBagCount: 0,
  })))
  return pending.length
}
