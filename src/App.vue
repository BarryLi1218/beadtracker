<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  BAG_CAPACITY,
  COLOR_CODES,
  bottleCapacityFor,
  getInventory,
  receiveAllPendingBags,
  receivePendingBags,
  LOW_STOCK_THRESHOLD,
  saveStocks,
  type InventoryRow,
  type StockInput,
} from './data'

type InventoryDraft = InventoryRow & {
  bottleQuantityText: string
  bagCountText: string
  pendingBagCountText: string
  dirty: boolean
  saveState: 'saved' | 'waiting' | 'saving' | 'error'
  editRevision: number
}

const rows = ref<InventoryDraft[]>([])
const search = ref('')
const filter = ref<'all' | 'empty' | 'stocked'>('all')
const activeView = ref<'inventory' | 'low' | 'restock'>('inventory')
const sectionFilter = ref('all')
const bottleEntryMode = ref<'manual' | 'slider'>('manual')
const sectionOptions = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'M']
const lowStockThreshold = ref(LOW_STOCK_THRESHOLD)
const thresholdText = ref(String(LOW_STOCK_THRESHOLD))
const errorMessage = ref('')
const toastMessage = ref('')
const busy = ref(false)
const saveTimers = new Map<string, number>()
const backupInput = ref<HTMLInputElement | null>(null)

async function refresh() {
  rows.value = (await getInventory()).map((row) => ({
    ...row,
    bottleQuantityText: String(row.bottleQuantity),
    bagCountText: String(row.bagCount),
    pendingBagCountText: String(row.pendingBagCount),
    dirty: false,
    saveState: 'saved' as const,
    editRevision: 0,
  }))
}

function totalFor(row: InventoryDraft) {
  return draftNumber(row.bottleQuantityText) + draftNumber(row.bagCountText) * BAG_CAPACITY
}

function draftNumber(value: string) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : 0
}

function draftCapacity(row: InventoryDraft) {
  return row.bottleCapacity
}

function isLow(row: InventoryDraft) {
  const total = totalFor(row)
  return total > 0 && total < lowStockThreshold.value
}

function isEmpty(row: InventoryDraft) {
  return totalFor(row) === 0
}

const totalPieces = computed(() => rows.value.reduce((sum, row) => sum + totalFor(row), 0))
const bottlePieces = computed(() => rows.value.reduce((sum, row) => sum + draftNumber(row.bottleQuantityText), 0))
const bagUnits = computed(() => rows.value.reduce((sum, row) => sum + draftNumber(row.bagCountText), 0))
const pendingBagUnits = computed(() => rows.value.reduce((sum, row) => sum + draftNumber(row.pendingBagCountText), 0))
const lowCount = computed(() => rows.value.filter(isLow).length)
const pendingColorCount = computed(() => rows.value.filter((row) => draftNumber(row.pendingBagCountText) > 0).length)

const scopedRows = computed(() => {
  const query = search.value.trim().toUpperCase()
  return rows.value.filter((row) => {
    if (query && !row.code.includes(query)) return false
    if (!query && sectionFilter.value !== 'all' && !row.code.startsWith(sectionFilter.value)) return false
    return true
  })
})

const scopeEmptyCount = computed(() => scopedRows.value.filter(isEmpty).length)
const pendingRows = computed(() => {
  const query = search.value.trim().toUpperCase()
  return rows.value.filter((row) => (!query || row.code.includes(query)) && draftNumber(row.pendingBagCountText) > 0)
})
const lowStockRows = computed(() => {
  const query = search.value.trim().toUpperCase()
  return rows.value.filter((row) => (!query || row.code.includes(query)) && isLow(row))
})
const restockRows = computed(() => pendingRows.value.sort((a, b) => draftNumber(b.pendingBagCountText) - draftNumber(a.pendingBagCountText)))
const restockBagUnits = computed(() => restockRows.value.reduce((sum, row) => sum + draftNumber(row.pendingBagCountText), 0))

const visibleRows = computed(() => scopedRows.value.filter((row) => {
    if (filter.value === 'empty') return isEmpty(row)
    if (filter.value === 'stocked') return !isEmpty(row)
    return true
}))

const displayRows = computed(() => activeView.value === 'restock' ? restockRows.value : activeView.value === 'low' ? lowStockRows.value : visibleRows.value)

function cancelScheduledSave(row: InventoryDraft) {
  const timer = saveTimers.get(row.code)
  if (timer !== undefined) window.clearTimeout(timer)
  saveTimers.delete(row.code)
}

function queueAutosave(row: InventoryDraft, delay = 600) {
  cancelScheduledSave(row)
  row.saveState = 'waiting'
  saveTimers.set(row.code, window.setTimeout(() => void persistRow(row), delay))
}

async function persistRow(row: InventoryDraft) {
  saveTimers.delete(row.code)
  if (!row.dirty) return
  if (busy.value) {
    queueAutosave(row, 250)
    return
  }
  const revision = row.editRevision
  try {
    row.saveState = 'saving'
    const input = stockInput(row)
    await saveStocks([input])
    if (row.editRevision === revision) applySavedInput(row, input)
    else queueAutosave(row, 250)
  } catch (error) {
    row.saveState = 'error'
    errorMessage.value = error instanceof Error ? error.message : '自动保存失败，请检查输入后重试。'
  }
}

function saveRowNow(row: InventoryDraft) {
  cancelScheduledSave(row)
  return persistRow(row)
}

function cancelAllScheduledSaves() {
  for (const timer of saveTimers.values()) window.clearTimeout(timer)
  saveTimers.clear()
}

function markDirty(row: InventoryDraft) {
  row.dirty = true
  row.editRevision += 1
  errorMessage.value = ''
  queueAutosave(row)
}

function setBottleFromSlider(row: InventoryDraft, event: Event) {
  row.bottleQuantityText = (event.target as HTMLInputElement).value
  markDirty(row)
}

function applySavedInput(row: InventoryDraft, input: StockInput) {
  Object.assign(row, {
    ...input,
    bagQuantity: input.bagCount * BAG_CAPACITY,
    total: input.bottleQuantity + input.bagCount * BAG_CAPACITY,
    isLow: input.bottleQuantity + input.bagCount * BAG_CAPACITY > 0 && input.bottleQuantity + input.bagCount * BAG_CAPACITY < lowStockThreshold.value,
    isEmpty: input.bottleQuantity + input.bagCount * BAG_CAPACITY === 0,
    bottleQuantityText: String(input.bottleQuantity),
    bottleCapacity: bottleCapacityFor(input.code),
    bagCountText: String(input.bagCount),
    pendingBagCountText: String(input.pendingBagCount),
    dirty: false,
    saveState: 'saved',
  })
}

async function adjustBags(row: InventoryDraft, delta: number) {
  if (busy.value) return
  cancelScheduledSave(row)
  try {
    const input = stockInput(row)
    if (delta < 0 && input.bagCount < 1) return
    busy.value = true
    errorMessage.value = ''
    const next: StockInput = delta < 0
      ? { ...input, bagCount: input.bagCount - 1, bottleQuantity: Math.min(input.bottleQuantity + BAG_CAPACITY, bottleCapacityFor(input.code)) }
      : { ...input, bagCount: input.bagCount + 1 }
    await saveStocks([next])
    applySavedInput(row, next)
    if (delta < 0) showToast(`${row.code} 已拆 1 袋，瓶内增加 1,000 颗（不超过瓶内上限）。`)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '小袋库存更新失败。'
  } finally {
    busy.value = false
  }
}

async function adjustPendingBags(row: InventoryDraft, delta: number) {
  if (busy.value) return
  cancelScheduledSave(row)
  try {
    const input = stockInput(row)
    const next: StockInput = { ...input, pendingBagCount: Math.max(0, input.pendingBagCount + delta) }
    busy.value = true
    errorMessage.value = ''
    await saveStocks([next])
    applySavedInput(row, next)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '待补数量更新失败。'
  } finally {
    busy.value = false
  }
}

function requiredInteger(value: string, label: string) {
  if (value.trim() === '') throw new Error(`${label}为必填项。`)
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 0) throw new Error(`${label}必须填写大于或等于 0 的整数。`)
  return number
}

function stockInput(row: InventoryDraft): StockInput {
  return {
    code: row.code,
    bottleQuantity: requiredInteger(row.bottleQuantityText, `${row.code} 瓶内数量`),
    bagCount: requiredInteger(row.bagCountText, `${row.code} 小袋数量`),
    pendingBagCount: requiredInteger(row.pendingBagCountText, `${row.code} 待补小袋数量`),
  }
}


async function receiveBags(row: InventoryDraft) {
  if (busy.value) return
  try {
    busy.value = true
    errorMessage.value = ''
    cancelScheduledSave(row)
    const input = stockInput(row)
    if (row.dirty) await saveStocks([input])
    await receivePendingBags(row.code)
    applySavedInput(row, { ...input, bagCount: input.bagCount + input.pendingBagCount, pendingBagCount: 0 })
    showToast(`${row.code} 已将待补小袋转为现有库存。`)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '入库失败，请重试。'
  } finally {
    busy.value = false
  }
}

async function receiveAllBags() {
  if (busy.value || pendingColorCount.value < 1) return
  try {
    busy.value = true
    errorMessage.value = ''
    cancelAllScheduledSaves()
    const dirtyInputs = rows.value.filter((row) => row.dirty).map(stockInput)
    if (dirtyInputs.length) await saveStocks(dirtyInputs)
    const count = await receiveAllPendingBags()
    await refresh()
    showToast(`已将 ${count} 种颜色的待补小袋全部入库。`)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '批量入库失败，请重试。'
  } finally {
    busy.value = false
  }
}

function loadThreshold() {
  try {
    const saved = window.localStorage.getItem('beadtracker-low-stock-threshold')
    const value = saved === null ? LOW_STOCK_THRESHOLD : Number(saved)
    if (Number.isSafeInteger(value) && value >= 0) lowStockThreshold.value = value
  } catch {
    lowStockThreshold.value = LOW_STOCK_THRESHOLD
  }
  thresholdText.value = String(lowStockThreshold.value)
}

function saveThreshold() {
  const rawValue = String(thresholdText.value)
  if (rawValue.trim() === '') return
  const value = Number(rawValue)
  if (!Number.isSafeInteger(value) || value < 0) {
    errorMessage.value = '低库存阈值必须填写大于或等于 0 的整数。'
    return
  }
  lowStockThreshold.value = value
  try { window.localStorage.setItem('beadtracker-low-stock-threshold', String(value)) } catch { /* The current setting still applies for this page session. */ }
  errorMessage.value = ''
}

async function downloadBackup() {
  if (busy.value) return
  try {
    busy.value = true
    cancelAllScheduledSaves()
    const dirtyInputs = rows.value.filter((row) => row.dirty).map(stockInput)
    if (dirtyInputs.length) {
      await saveStocks(dirtyInputs)
      for (const row of rows.value.filter((item) => item.dirty)) {
        applySavedInput(row, stockInput(row))
      }
    }
    const inventory = await getInventory()
    const backup = {
      app: 'beadtracker',
      version: 1,
      createdAt: new Date().toISOString(),
      lowStockThreshold: lowStockThreshold.value,
      inventory: inventory.map(({ code, bottleQuantity, bagCount, pendingBagCount }) => ({
        code, bottleQuantity, bagCount, pendingBagCount,
      })),
    }
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `拼豆库存备份-${new Date().toISOString().slice(0, 10)}.json`
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    showToast('库存备份文件已导出。')
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出备份失败。'
  } finally {
    busy.value = false
  }
}

async function applyBackupData(raw: unknown, source: string) {
  if (!raw || typeof raw !== 'object') throw new Error('备份文件格式无效。')
  const backup = raw as {
    app?: string
    version?: number
    lowStockThreshold?: number
    inventory?: StockInput[]
  }
  const inventory = backup.inventory
  if (!Array.isArray(inventory)) throw new Error('备份文件缺少库存列表。')
  const codes = new Set(inventory.map((stock) => stock?.code))
  if (backup.app !== 'beadtracker' || backup.version !== 1 || inventory.length !== COLOR_CODES.length || codes.size !== COLOR_CODES.length || COLOR_CODES.some((code) => !codes.has(code))) {
    throw new Error('备份文件不完整或格式不受支持。')
  }
  if (backup.lowStockThreshold !== undefined && (!Number.isSafeInteger(backup.lowStockThreshold) || backup.lowStockThreshold < 0)) {
    throw new Error('备份中的低库存阈值无效。')
  }
  if (!window.confirm(`确定从${source}恢复吗？这会覆盖此设备当前的全部颜色库存。建议先导出当前备份。`)) return
  busy.value = true
  try {
    cancelAllScheduledSaves()
    await saveStocks(inventory)
    if (backup.lowStockThreshold !== undefined) {
      lowStockThreshold.value = backup.lowStockThreshold
      thresholdText.value = String(backup.lowStockThreshold)
      try { window.localStorage.setItem('beadtracker-low-stock-threshold', String(backup.lowStockThreshold)) } catch { /* Keep the current setting for this page session. */ }
    }
    await refresh()
    showToast(`已从${source}恢复库存。`)
  } finally {
    busy.value = false
  }
}

async function restoreBackup(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  try {
    await applyBackupData(JSON.parse(await file.text()), '备份文件')
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '恢复备份失败。'
  } finally {
    input.value = ''
  }
}

async function restoreRepositoryBackup() {
  if (busy.value) return
  try {
    busy.value = true
    const backupUrl = `${import.meta.env.BASE_URL}inventory-backup.json?updated=${Date.now()}`
    const response = await fetch(backupUrl, { cache: 'no-store' })
    if (!response.ok) throw new Error('暂时无法读取仓库备份文件。')
    const backup: unknown = await response.json()
    busy.value = false
    await applyBackupData(backup, '代码库备份')
  } catch (error) {
    busy.value = false
    errorMessage.value = error instanceof Error ? error.message : '读取代码库备份失败。'
  }
}

function showToast(message: string) {
  toastMessage.value = message
  window.setTimeout(() => {
    if (toastMessage.value === message) toastMessage.value = ''
  }, 2600)
}

function formatNumber(value: number) {
  return new Intl.NumberFormat('zh-CN').format(value)
}

function bottleEstimateLabel(row: InventoryDraft) {
  const count = draftNumber(row.bottleQuantityText)
  const percent = Math.min(100, Math.round((count / draftCapacity(row)) * 100))
  return `约 ${percent}% 瓶`
}

onMounted(async () => {
  loadThreshold()
  await refresh()
})

function flushDirtyRows() {
  cancelAllScheduledSaves()
  const inputs = rows.value.filter((row) => row.dirty).map((row) => {
    try { return stockInput(row) } catch { return null }
  }).filter((input): input is StockInput => input !== null)
  if (inputs.length) void saveStocks(inputs)
}

function onPageHidden() {
  if (document.visibilityState === 'hidden') flushDirtyRows()
}

document.addEventListener('visibilitychange', onPageHidden)

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onPageHidden)
  cancelAllScheduledSaves()
  flushDirtyRows()
})
</script>

<template>
  <div class="app-shell">
    <header class="topbar">
      <div class="brand" aria-label="拼豆库存首页">
        <span class="brand-mark">豆</span>
        <span><strong>拼豆库存</strong><small>BEAD STOCK</small></span>
      </div>
      <span class="local-badge"><i></i>自动保存到此设备</span>
    </header>

    <main class="main-content">
      <section class="intro-row">
        <div>
          <p class="eyebrow">BEAD INVENTORY</p>
          <h1>颜色与库存</h1>
          <p class="intro-copy">记录每色瓶内数量与未拆袋库存。</p>
        </div>
        <div class="catalog-count"><strong>{{ rows.length }}</strong><span>种颜色</span></div>
      </section>

      <section class="metrics" aria-label="库存统计">
        <article class="metric-card metric-total">
          <span class="metric-symbol">∑</span>
          <div><small>库存总数（估算）</small><strong>{{ formatNumber(totalPieces) }}</strong><span>颗</span></div>
        </article>
        <article class="metric-card">
          <span class="metric-symbol bottle-symbol">▣</span>
          <div><small>瓶内数量（估算）</small><strong>{{ formatNumber(bottlePieces) }}</strong><span>颗</span></div>
        </article>
        <article class="metric-card">
          <span class="metric-symbol bag-symbol">▤</span>
          <div><small>未拆小袋</small><strong>{{ formatNumber(bagUnits) }}</strong><span>袋 · {{ formatNumber(bagUnits * BAG_CAPACITY) }} 颗</span></div>
        </article>
        <article class="metric-card">
          <span class="metric-symbol pending-symbol">＋</span>
          <div><small>待补小袋</small><strong>{{ formatNumber(pendingBagUnits) }}</strong><span>袋待采购</span></div>
        </article>
        <article class="metric-card metric-warning">
          <span class="metric-symbol warning-symbol">!</span>
          <div><small>低库存颜色</small><strong>{{ lowCount }}</strong><span>低于 {{ formatNumber(lowStockThreshold) }} 颗</span></div>
        </article>
      </section>

      <nav class="quick-nav" aria-label="库存视图">
        <button :class="{ active: activeView === 'inventory' }" @click="activeView = 'inventory'">全部 <span>{{ rows.length }}</span></button>
        <button :class="{ active: activeView === 'low' }" @click="activeView = 'low'">低库存 <span>{{ lowCount }}</span></button>
        <button :class="{ active: activeView === 'restock' }" @click="activeView = 'restock'">待补货 <span>{{ pendingColorCount }}</span></button>
      </nav>

      <section class="inventory-section">
        <div class="section-heading">
          <div><h2>{{ activeView === 'restock' ? '待补货' : activeView === 'low' ? '低库存' : '全部颜色' }}</h2><p>{{ activeView === 'restock' ? '这里只显示待补小袋数量大于 0 的颜色。' : activeView === 'low' ? '显示库存低于判断线的颜色，可直接调整瓶内估算。' : '普通颜色瓶内上限 1,000 颗；H2、H7 瓶内估算上限 5,000 颗。' }}</p></div>
        </div>

        <div v-if="activeView === 'low'" class="threshold-control low-threshold-settings">
          <div><strong>低库存判断线</strong><small>总库存低于此数量时列入本页，输入后自动保存</small></div>
          <div class="threshold-input"><input v-model="thresholdText" type="number" min="0" step="100" aria-label="低库存判断阈值" @input="saveThreshold" /><span>颗</span></div>
        </div>
        <details v-if="activeView === 'inventory'" class="backup-panel">
          <summary><strong>数据备份</strong><small>自动保存到此设备；也可从备份文件或代码库恢复</small></summary>
          <div class="backup-actions"><button class="secondary-button" :disabled="busy" @click="downloadBackup">导出当前备份</button><button class="secondary-button" :disabled="busy" @click="backupInput?.click()">从文件恢复</button><button class="secondary-button" :disabled="busy" @click="restoreRepositoryBackup">从代码库备份恢复</button><input ref="backupInput" type="file" accept="application/json,.json" class="visually-hidden" @change="restoreBackup" /></div>
          <small class="backup-note">代码库备份位于 public/inventory-backup.json。导出后需替换该文件并提交到仓库，Pages 页面不能直接写入仓库。</small>
        </details>

        <div class="toolbar">
          <div class="toolbar-controls" :class="{ 'single-control': activeView !== 'inventory' }">
            <label v-if="activeView === 'inventory'" class="section-picker"><span>颜色分区</span><select v-model="sectionFilter"><option value="all">全部字母</option><option v-for="section in sectionOptions" :key="section" :value="section">{{ section }} 组</option></select></label>
            <label class="search-box"><span>⌕</span><input v-model="search" placeholder="搜索编号，例如 A1、H2" aria-label="搜索颜色编号" /></label>
          </div>
          <div class="entry-mode"><span>瓶内录入方式</span><div><button :class="{ active: bottleEntryMode === 'manual' }" @click="bottleEntryMode = 'manual'">手动输入</button><button :class="{ active: bottleEntryMode === 'slider' }" @click="bottleEntryMode = 'slider'">100 颗滑动</button></div></div>
          <div v-if="activeView === 'inventory'" class="filter-pills" aria-label="筛选全部库存">
            <button :class="{ active: filter === 'all' }" @click="filter = 'all'">全部 {{ scopedRows.length }}</button>
            <button :class="{ active: filter === 'empty' }" @click="filter = 'empty'">无库存 {{ scopeEmptyCount }}</button>
            <button :class="{ active: filter === 'stocked' }" @click="filter = 'stocked'">有库存 {{ scopedRows.length - scopeEmptyCount }}</button>
          </div>
          <div v-if="activeView === 'restock'" class="restock-toolbar"><span>{{ restockRows.length }} 种颜色 · {{ restockBagUnits }} 袋待补</span><button class="primary-button" :disabled="busy || pendingColorCount === 0" @click="receiveAllBags">{{ busy ? '正在入库…' : '全部待补一键入库' }}</button></div>
        </div>

        <p v-if="errorMessage" class="error-message" role="alert">{{ errorMessage }}</p>

        <div v-if="displayRows.length" class="inventory-grid">
          <article v-for="row in displayRows" :key="row.code" class="inventory-card" :class="{ low: isLow(row), empty: isEmpty(row) }">
            <header class="card-heading">
              <div class="color-id"><span class="code-mark">{{ row.code.slice(0, 1) }}</span><div><h3>{{ row.code }}</h3><small>瓶内库存</small></div></div>
              <span v-if="isEmpty(row)" class="stock-status empty-status">无库存</span>
              <span v-else-if="isLow(row)" class="stock-status low-status">快用完</span>
              <span v-else class="stock-status ok-status">有库存</span>
            </header>

            <div class="quantity-fields">
              <label class="quantity-field">
                <span class="field-label">瓶内估算 <small>{{ bottleEstimateLabel(row) }}</small></span>
                <span v-if="bottleEntryMode === 'manual'" class="number-control"><input v-model="row.bottleQuantityText" type="text" inputmode="numeric" pattern="[0-9]*" required :disabled="busy" :aria-label="`${row.code} 瓶内估算颗数`" @input="markDirty(row)" @change="saveRowNow(row)" /><b>颗</b></span>
                <div v-else class="range-control"><input type="range" min="0" :max="draftCapacity(row)" :disabled="busy" step="100" :value="row.bottleQuantityText" :aria-label="`${row.code} 瓶内数量滑杆，每档 100 颗`" @input="setBottleFromSlider(row, $event)" @change="saveRowNow(row)" /><span>0</span><span>{{ formatNumber(draftCapacity(row)) }}</span></div>
                <small class="field-hint">瓶内估算上限 {{ formatNumber(draftCapacity(row)) }} 颗</small>
              </label>

              <div class="quantity-field bag-field">
                <span class="field-label">未拆小袋 <small>每袋 1000 颗</small></span>
                <div class="stepper" :aria-label="`${row.code} 未拆小袋库存`"><button type="button" :disabled="busy || Number(row.bagCountText) < 1" :aria-label="`拆开一袋 ${row.code} 并补满瓶内库存`" @click="adjustBags(row, -1)">−</button><strong>{{ row.bagCountText || 0 }}</strong><button type="button" :disabled="busy" aria-label="增加未拆小袋" @click="adjustBags(row, 1)">＋</button><span>袋</span></div>
                <small class="field-hint">每袋 1000 颗；拆袋后计入瓶内，不超过瓶内上限</small>
              </div>

              <div class="quantity-field pending-field">
                <span class="field-label">待补小袋 <small>待采购数量</small></span>
                <div class="stepper pending-stepper" :aria-label="`${row.code} 待补小袋库存`"><button type="button" :disabled="busy || Number(row.pendingBagCountText) < 1" aria-label="减少待补数量" @click="adjustPendingBags(row, -1)">−</button><strong>{{ row.pendingBagCountText || 0 }}</strong><button type="button" :disabled="busy" aria-label="增加待补数量" @click="adjustPendingBags(row, 1)">＋</button><span>袋</span></div>
                <button class="receive-button" type="button" :disabled="busy || Number(row.pendingBagCountText) < 1" @click="receiveBags(row)">已买到，转入现有袋库存</button>
              </div>
            </div>

            <div class="card-total"><span>该颜色总库存约</span><strong>{{ formatNumber(totalFor(row)) }} <small>颗</small></strong></div>

            <footer class="card-actions" :class="`save-${row.saveState}`" role="status">
              <span v-if="row.saveState === 'waiting'">待保存</span>
              <span v-else-if="row.saveState === 'saving'">保存中…</span>
              <span v-else-if="row.saveState === 'error'">保存失败：请检查输入</span>
              <span v-else>已自动保存</span>
            </footer>
          </article>
        </div>
        <div v-else class="empty-state"><span>⌕</span><strong>{{ activeView === 'restock' ? '当前没有待补货颜色' : activeView === 'low' ? '当前没有低库存颜色' : '没有匹配的颜色' }}</strong><small>{{ activeView === 'restock' ? '在全部颜色里增加待补小袋数量，这里只显示待补货。' : activeView === 'low' ? '可调整判断线，或在全部颜色中修改库存。' : '试试其他编号或切换分区、库存筛选。' }}</small></div>
      </section>
    </main>

    <div v-if="toastMessage" class="toast" role="status">{{ toastMessage }}</div>
  </div>
</template>
