<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  addColor, adjustStock, createChart, createPurchase, createReceipt, createWork, db, exportBackup,
  getInventory, getPurchaseLines, getWorks, importBackup, setRestock, settleWork, startWork, updateColor,
  type InventoryRow, type PurchaseLineView, type WorkView,
} from './data'

const route = useRoute()
const router = useRouter()
const mobileMoreOpen = ref(false)
const sections = [
  { id: 'overview', label: '总览', icon: '⌂' }, { id: 'inventory', label: '库存', icon: '▦' },
  { id: 'charts', label: '图纸', icon: '▧' }, { id: 'works', label: '作品', icon: '✧' },
  { id: 'restock', label: '补货', icon: '＋' }, { id: 'stats', label: '统计', icon: '▤' },
  { id: 'settings', label: '备份', icon: '↥' },
]
const active = computed(() => sections.some((item) => item.id === route.params.section) ? String(route.params.section) : 'overview')
const titles: Record<string, string> = { overview: '总览', inventory: '颜色与库存', charts: '图纸用量', works: '作品制作', restock: '补货与采购', stats: '库存统计', settings: '数据备份' }
const inventory = ref<InventoryRow[]>([])
const charts = ref<{ id: string; name: string; createdAt: string; total: number; colors: number; lines: { colorId: string; quantity: number; label: string }[] }[]>([])
const purchases = ref<PurchaseLineView[]>([])
const works = ref<WorkView[]>([])
const restockQuantities = ref<Record<string, number>>({})
const movements = ref<{ id: string; type: string; colorId: string; quantityDelta: number; occurredAt: string; reason: string; colorLabel: string }[]>([])
const search = ref('')
const toastMessage = ref('')
const dialog = ref('')
const errorMessage = ref('')
const colorForm = reactive({ brandName: '', code: '', name: '', hex: '#7a9b82', opening: 0, safetyStock: 0, accuracy: 'exact' as 'exact' | 'estimated' })
const adjustForm = reactive({ colorId: '', quantity: 0, reason: '' })
const editForm = reactive({ colorId: '', name: '', hex: '#7a9b82', safetyStock: 0, accuracy: 'exact' as 'exact' | 'estimated' })
const chartForm = reactive({ name: '', lines: [{ colorId: '', quantity: 0 }] as { colorId: string; quantity: number }[] })
const workForm = reactive({ chartId: '', name: '' })
const activeWork = ref<WorkView | null>(null)
const actuals = ref<Record<string, number>>({})
const purchaseForm = reactive({ orderedAt: new Date().toISOString().slice(0, 10), note: '', lines: [] as { colorId: string; quantity: number; unitPrice: number | null }[] })
const receiptForm = reactive({ receivedAt: new Date().toISOString().slice(0, 10), note: '', lines: [] as { colorId: string; quantity: number | null; purchaseLineId: string | null }[] })
const selectedRestock = ref<string[]>([])
const importInput = ref<HTMLInputElement | null>(null)
const busy = ref(false)
const persistentStorage = ref<boolean | null>(null)
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10)

function navigate(section: string) { mobileMoreOpen.value = false; router.push(`/${section}`) }
function showToast(message: string) { toastMessage.value = message; window.setTimeout(() => { if (toastMessage.value === message) toastMessage.value = '' }, 2800) }
function showError(error: unknown) { errorMessage.value = error instanceof Error ? error.message : '操作没有完成，请重试。' }
function clearError() { errorMessage.value = '' }
function closeDialog() { dialog.value = ''; errorMessage.value = '' }
function colorLabel(colorId: string) {
  const color = inventory.value.find((item) => item.id === colorId)
  return color ? `${color.code} ${color.name}` : '颜色已删除'
}

async function refresh() {
  const [rows, chartRows, estimates, purchaseRows, workRows, restockRows, movementRows] = await Promise.all([
    getInventory(), db.charts.toArray(), db.chartEstimates.toArray(), getPurchaseLines(), getWorks(), db.restockItems.toArray(), db.movements.orderBy('occurredAt').reverse().limit(12).toArray(),
  ])
  inventory.value = rows
  const estimateColor = new Map(rows.map((row) => [row.id, `${row.code} ${row.name}`]))
  charts.value = chartRows.map((chart) => {
    const lines = estimates.filter((line) => line.chartId === chart.id).map((line) => ({ colorId: line.colorId, quantity: line.estimatedQuantity, label: estimateColor.get(line.colorId) ?? '颜色已删除' }))
    return { ...chart, total: lines.reduce((sum, line) => sum + line.quantity, 0), colors: lines.length, lines }
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  purchases.value = purchaseRows
  works.value = workRows
  restockQuantities.value = Object.fromEntries(restockRows.map((item) => [item.colorId, item.quantity]))
  const colorMap = new Map(rows.map((row) => [row.id, `${row.code} ${row.name}`]))
  movements.value = movementRows.map((item) => ({ ...item, colorLabel: colorMap.get(item.colorId) ?? '颜色已删除' }))
}

const filteredInventory = computed(() => inventory.value.filter((row) => `${row.brandName}${row.code}${row.name}`.toLowerCase().includes(search.value.trim().toLowerCase())))
const lowStock = computed(() => inventory.value.filter((row) => row.safetyStock > 0 && row.available <= row.safetyStock))
const activeWorks = computed(() => works.value.filter((work) => work.status === 'planned' || work.status === 'in_progress'))
const totalPieces = computed(() => inventory.value.reduce((sum, row) => sum + row.onHand, 0))
const outstandingPurchaseLines = computed(() => purchases.value.filter((line) => line.outstanding > 0))
const totalUse = computed(() => Math.abs(movements.value.filter((item) => item.type === 'consumption').reduce((sum, item) => sum + Math.min(0, item.quantityDelta), 0)))

onMounted(async () => {
  await refresh()
  try { persistentStorage.value = await navigator.storage?.persisted?.() ?? false } catch { persistentStorage.value = false }
})
watch(() => route.params.section, clearError)

function openColorForm() {
  Object.assign(colorForm, { brandName: '', code: '', name: '', hex: '#7a9b82', opening: 0, safetyStock: 0, accuracy: 'exact' })
  dialog.value = 'color'
}
async function saveColor() {
  try { await addColor({ ...colorForm }); closeDialog(); await refresh(); showToast('颜色和期初库存已保存。') } catch (error) { showError(error) }
}
function openAdjust(color: InventoryRow) {
  Object.assign(adjustForm, { colorId: color.id, quantity: 0, reason: '' }); dialog.value = 'adjust'
}
async function saveAdjust() {
  try { await adjustStock(adjustForm.colorId, Number(adjustForm.quantity), adjustForm.reason); closeDialog(); await refresh(); showToast('库存调整已记入流水。') } catch (error) { showError(error) }
}
function openEdit(color: InventoryRow) {
  Object.assign(editForm, { colorId: color.id, name: color.name, hex: color.hex, safetyStock: color.safetyStock, accuracy: color.accuracy }); dialog.value = 'edit-color'
}
async function saveEdit() {
  try { await updateColor(editForm.colorId, { name: editForm.name, hex: editForm.hex, safetyStock: Number(editForm.safetyStock), accuracy: editForm.accuracy }); closeDialog(); await refresh(); showToast('颜色资料已更新。') } catch (error) { showError(error) }
}
function addChartLine() { chartForm.lines.push({ colorId: '', quantity: 0 }) }
function openChartForm() { Object.assign(chartForm, { name: '', lines: [{ colorId: '', quantity: 0 }] }); dialog.value = 'chart' }
async function saveChart() {
  try { await createChart(chartForm.name, chartForm.lines.map((line) => ({ colorId: line.colorId, quantity: Number(line.quantity) }))); closeDialog(); await refresh(); showToast('图纸用量已保存。') } catch (error) { showError(error) }
}
function openWorkForm(chartId = '') { Object.assign(workForm, { chartId, name: '' }); dialog.value = 'work' }
async function saveWork() {
  try { await createWork(workForm.chartId, workForm.name); closeDialog(); await refresh(); showToast('作品已加入待制作列表。') } catch (error) { showError(error) }
}
async function beginWork(work: WorkView) {
  try { await startWork(work.id); await refresh(); showToast('已开始制作，并预留了对应库存。') } catch (error) { showError(error) }
}
function openSettle(work: WorkView) { activeWork.value = work; actuals.value = Object.fromEntries(work.usages.map((item) => [item.id, item.plannedQuantity])); dialog.value = 'settle' }
async function saveSettle(cancelled = false) {
  if (!activeWork.value) return
  try {
    await settleWork(activeWork.value.id, activeWork.value.usages.map((item) => ({ usageId: item.id, quantity: Number(actuals.value[item.id] ?? 0) })), cancelled)
    closeDialog(); activeWork.value = null; await refresh(); showToast(cancelled ? '作品已取消，已记录实际消耗并释放剩余预留。' : '作品已结算，库存已按实际消耗更新。')
  } catch (error) { showError(error) }
}
async function cancelPlanned(work: WorkView) {
  if (!window.confirm(`要取消待制作作品「${work.name}」吗？不会扣减库存。`)) return
  await db.works.update(work.id, { status: 'cancelled', completedAt: new Date().toISOString() }); await refresh(); showToast('待制作作品已取消。')
}

function openPurchase() {
  const colorIds = selectedRestock.value.length ? selectedRestock.value : inventory.value.filter((row) => restockQuantities.value[row.id]).map((row) => row.id)
  if (!colorIds.length) { showToast('先把颜色加入待采购清单。'); return }
  Object.assign(purchaseForm, { orderedAt: today(), note: '', lines: colorIds.map((colorId) => ({ colorId, quantity: 1000, unitPrice: null })) })
  dialog.value = 'purchase'
}
function addPurchaseLine() { purchaseForm.lines.push({ colorId: inventory.value[0]?.id ?? '', quantity: 1000, unitPrice: null }) }
async function savePurchase() {
  try { await createPurchase({ ...purchaseForm, lines: purchaseForm.lines.map((line) => ({ colorId: line.colorId, quantity: Number(line.quantity), unitPrice: line.unitPrice === null || String(line.unitPrice).trim() === '' ? null : Number(line.unitPrice) })) }); closeDialog(); selectedRestock.value = []; await refresh(); showToast('采购已记录；库存会在登记实际到货后增加。') } catch (error) { showError(error) }
}
function openReceipt() {
  const pending = outstandingPurchaseLines.value
  const selected = pending.filter((line) => selectedRestock.value.includes(line.colorId))
  const useLines = selected.length ? selected : pending.slice(0, 3)
  Object.assign(receiptForm, { receivedAt: today(), note: '', lines: useLines.map((line) => ({ colorId: line.colorId, quantity: null, purchaseLineId: line.id })) })
  if (!receiptForm.lines.length && inventory.value[0]) receiptForm.lines.push({ colorId: inventory.value[0].id, quantity: null, purchaseLineId: null })
  dialog.value = 'receipt'
}
function addReceiptLine() { receiptForm.lines.push({ colorId: inventory.value[0]?.id ?? '', quantity: null, purchaseLineId: null }) }
async function saveReceipt() {
  try { await createReceipt({ ...receiptForm, lines: receiptForm.lines.map((line) => ({ ...line, quantity: Number(line.quantity) })) }); closeDialog(); await refresh(); showToast('到货已按实际数量记入库存。') } catch (error) { showError(error) }
}
async function saveRestock(row: InventoryRow, event: Event) {
  const target = event.target as HTMLInputElement
  try { await setRestock(row.id, Number(target.value)); await refresh(); showToast(Number(target.value) ? '已加入待采购清单。' : '已从待采购清单移除。') } catch (error) { showError(error) }
}
async function exportData() {
  try {
    const backup = await exportBackup()
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `beadtracker-backup-${today()}.json`; anchor.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    showToast('备份文件已导出，请保存到安全位置。')
  } catch (error) { showError(error) }
}
async function importData(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return
  try {
    const value = JSON.parse(await file.text()) as unknown
    if (!window.confirm('导入会替换这台设备上的全部拼豆数据。建议先导出当前备份。确定继续吗？')) return
    busy.value = true
    await importBackup(value); await refresh(); showToast('备份已恢复到当前设备。')
  } catch (error) { showError(error) } finally { busy.value = false; target.value = '' }
}
async function requestPersistentStorage() {
  try {
    if (!navigator.storage?.persist) { persistentStorage.value = false; showToast('这个浏览器不支持申请长期保留本地数据，请继续定期导出备份。'); return }
    persistentStorage.value = await navigator.storage.persist()
    showToast(persistentStorage.value ? '浏览器已将本站数据标记为长期保留；仍建议定期备份。' : '浏览器未授予长期保留权限，请继续定期导出备份。')
  } catch { persistentStorage.value = false; showToast('无法申请长期保留权限，请继续定期导出备份。') }
}

function openRestockFor(row: InventoryRow) { selectedRestock.value = selectedRestock.value.includes(row.id) ? selectedRestock.value.filter((id) => id !== row.id) : [...selectedRestock.value, row.id] }
function toggleSelected(id: string) { selectedRestock.value = selectedRestock.value.includes(id) ? selectedRestock.value.filter((item) => item !== id) : [...selectedRestock.value, id] }
function dateLabel(value: string) { return value ? new Date(value).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }) : '—' }
function statusLabel(status: string) { return ({ planned: '待制作', in_progress: '制作中', completed: '已完成', cancelled: '已取消', recorded: '待到货', partial: '部分到货', received: '已到齐' } as Record<string, string>)[status] ?? status }
function movementLabel(type: string) { return ({ opening: '初始盘点', receipt: '到货入库', adjustment: '库存调整', consumption: '作品消耗' } as Record<string, string>)[type] ?? type }
</script>

<template>
  <div class="app-shell">
    <aside class="sidebar">
      <a class="brand" href="#/overview" @click.prevent="navigate('overview')"><span class="brand-mark">豆</span><span><strong>拼豆管家</strong><small>BeadTracker</small></span></a>
      <nav class="side-nav" aria-label="主导航">
        <button v-for="item in sections" :key="item.id" :class="{ active: active === item.id }" @click="navigate(item.id)"><span class="nav-icon">{{ item.icon }}</span>{{ item.label }}</button>
      </nav>
      <div class="side-note"><span class="status-dot"></span>仅保存在这台设备</div>
    </aside>

    <main class="main-content">
      <header class="topbar"><div><p class="eyebrow">BEADTRACKER · LOCAL</p><h1>{{ titles[active] }}</h1></div><div class="top-actions"><span class="local-badge"><span class="status-dot"></span>本机数据</span><button class="icon-button" aria-label="导出备份" title="导出备份" @click="exportData">↥</button></div></header>

      <section v-if="active === 'overview'" class="page-content">
        <div class="welcome-row"><div><p class="eyebrow">今天也慢慢做，颗颗都有数</p><h2>你好，今天想做点什么？</h2></div><button class="primary-button" @click="openColorForm">＋ 添加颜色和库存</button></div>
        <div class="metrics-grid">
          <article class="metric-card"><span class="metric-icon mint">▦</span><div><small>颜色种类</small><strong>{{ inventory.length }}</strong><span>个颜色</span></div></article>
          <article class="metric-card"><span class="metric-icon peach">◉</span><div><small>现有库存</small><strong>{{ totalPieces.toLocaleString() }}</strong><span>颗拼豆</span></div></article>
          <article class="metric-card"><span class="metric-icon lilac">✧</span><div><small>制作中作品</small><strong>{{ activeWorks.filter((work) => work.status === 'in_progress').length }}</strong><span>个作品</span></div></article>
          <article class="metric-card"><span class="metric-icon sand">!</span><div><small>低库存颜色</small><strong>{{ lowStock.length }}</strong><span>个需要留意</span></div></article>
        </div>

        <div class="overview-grid">
          <article class="panel"><div class="panel-heading"><div><h3>需要补充的颜色</h3><p>根据你设置的安全库存提醒</p></div><button class="text-button" @click="navigate('restock')">查看补货 →</button></div>
            <div v-if="lowStock.length" class="compact-list"><div v-for="row in lowStock.slice(0, 5)" :key="row.id" class="compact-row"><span class="swatch" :style="{ background: row.hex }"></span><span class="row-main"><strong>{{ row.code }} {{ row.name }}</strong><small>{{ row.brandName }}</small></span><span class="row-value warning">剩 {{ row.available }} 颗</span></div></div>
            <div v-else class="empty-state"><span>✦</span><strong>{{ inventory.length ? '库存状态不错' : '先添加你的第一种颜色' }}</strong><small>{{ inventory.length ? '当前没有低于安全库存的颜色。' : '记录颜色和盘点数量，开始建立你的库存。' }}</small><button v-if="!inventory.length" class="secondary-button" @click="openColorForm">添加颜色</button></div>
          </article>
          <article class="panel"><div class="panel-heading"><div><h3>最近库存流水</h3><p>每次变化都会留下记录</p></div><button class="text-button" @click="navigate('stats')">查看统计 →</button></div>
            <div v-if="movements.length" class="compact-list"><div v-for="movement in movements.slice(0, 5)" :key="movement.id" class="compact-row"><span class="movement-mark" :class="movement.quantityDelta > 0 ? 'positive' : 'negative'">{{ movement.quantityDelta > 0 ? '＋' : '−' }}</span><span class="row-main"><strong>{{ movement.colorLabel }}</strong><small>{{ movementLabel(movement.type) }} · {{ dateLabel(movement.occurredAt) }}</small></span><span class="row-value" :class="movement.quantityDelta > 0 ? 'positive-text' : 'negative-text'">{{ movement.quantityDelta > 0 ? '+' : '' }}{{ movement.quantityDelta }}</span></div></div>
            <div v-else class="empty-state compact-empty"><span>↟</span><strong>还没有库存记录</strong><small>初次盘点或登记到货后，流水会显示在这里。</small></div>
          </article>
        </div>
        <article class="tip-banner"><span class="tip-icon">✳</span><div><strong>数据留在你的手机里</strong><p>关闭浏览器不会清除库存。记得定期导出备份，换手机或清理网站数据前先保存一份。</p></div><button class="text-button" @click="navigate('settings')">备份数据 →</button></article>
      </section>

      <section v-else-if="active === 'inventory'" class="page-content">
        <div class="page-intro"><div><h2>每一种颜色，都清清楚楚</h2><p>库存按颗记录；准确数量和估算数量分开展示。</p></div><button class="primary-button" @click="openColorForm">＋ 新增颜色</button></div>
        <div class="toolbar"><label class="search-box"><span>⌕</span><input v-model="search" placeholder="搜索颜色编号、名称或品牌" /></label><span class="count-label">{{ filteredInventory.length }} 个颜色</span></div>
        <div v-if="filteredInventory.length" class="color-grid"><article v-for="row in filteredInventory" :key="row.id" class="color-card"><div class="color-card-head"><span class="swatch large" :style="{ background: row.hex }"></span><button class="more-button" :aria-label="`编辑${row.code}`" @click="openEdit(row)">···</button></div><div class="color-code">{{ row.code }} <span class="accuracy-tag" :class="row.accuracy">{{ row.accuracy === 'exact' ? '准确' : '估算' }}</span></div><strong class="color-name">{{ row.name }}</strong><small class="brand-name">{{ row.brandName }}</small><div class="stock-number"><strong>{{ row.onHand.toLocaleString() }}</strong><span>颗现存</span></div><div class="stock-meta"><span>预留 {{ row.reserved }}</span><span>可用 {{ row.available }}</span></div><div class="card-actions"><button class="secondary-button" @click="openAdjust(row)">调整库存</button><button class="secondary-button" :class="{ selected: selectedRestock.includes(row.id) }" @click="openRestockFor(row)">{{ selectedRestock.includes(row.id) ? '已选补货' : '＋ 补货' }}</button></div></article></div>
        <div v-else class="empty-state large-empty"><span>◌</span><strong>{{ search ? '没有找到这个颜色' : '库存还是空的' }}</strong><small>{{ search ? '试试颜色编号、名称或品牌。' : '添加颜色时可以一起录入首次盘点数量。' }}</small><button v-if="!search" class="primary-button" @click="openColorForm">添加第一种颜色</button></div>
      </section>

      <section v-else-if="active === 'charts'" class="page-content">
        <div class="page-intro"><div><h2>把图纸用量整理成清单</h2><p>首版手动录入或校对每种颜色的预计用量。</p></div><button class="primary-button" :disabled="!inventory.length" @click="openChartForm">＋ 新建用量清单</button></div>
        <div v-if="charts.length" class="chart-grid"><article v-for="chart in charts" :key="chart.id" class="panel chart-card"><div class="chart-art">▦</div><div class="chart-body"><div class="panel-heading"><h3>{{ chart.name }}</h3><span class="soft-tag">手动录入</span></div><p>{{ chart.colors }} 种颜色 · {{ chart.total.toLocaleString() }} 颗</p><div class="chart-colors"><span v-for="line in chart.lines.slice(0, 4)" :key="line.colorId" class="mini-color"><i class="swatch" :style="{ background: inventory.find((color) => color.id === line.colorId)?.hex ?? '#ddd' }"></i>{{ line.label }} × {{ line.quantity }}</span></div><button class="secondary-button wide-button" @click="openWorkForm(chart.id)">用这份清单创建作品</button></div></article></div>
        <div v-else class="empty-state large-empty"><span>▧</span><strong>还没有图纸用量</strong><small>先添加颜色，就可以手动录入图纸中每种豆子的数量。</small><button class="primary-button" :disabled="!inventory.length" @click="openChartForm">新建用量清单</button></div>
      </section>

      <section v-else-if="active === 'works'" class="page-content">
        <div class="page-intro"><div><h2>想做的作品，都有自己的进度</h2><p>开始制作时预留库存，完成后按实际消耗结算。</p></div><button class="primary-button" :disabled="!charts.length" @click="openWorkForm()">＋ 添加作品</button></div>
        <div v-if="works.length" class="work-list"><article v-for="work in works" :key="work.id" class="panel work-card"><div class="work-symbol">✧</div><div class="work-content"><div class="work-title"><div><h3>{{ work.name }}</h3><small>{{ charts.find((chart) => chart.id === work.chartId)?.name ?? '用量清单' }} · {{ work.usages.length }} 种颜色</small></div><span class="soft-tag" :class="work.status">{{ statusLabel(work.status) }}</span></div><p class="work-quantity">预计用量 <strong>{{ work.totalPlanned.toLocaleString() }}</strong> 颗</p><div class="work-actions"><button v-if="work.status === 'planned'" class="primary-button" @click="beginWork(work)">开始制作</button><button v-if="work.status === 'planned'" class="secondary-button" @click="cancelPlanned(work)">取消</button><button v-if="work.status === 'in_progress'" class="primary-button" @click="openSettle(work)">记录实际用量并完成</button><button v-if="work.status === 'in_progress'" class="secondary-button" @click="openSettle(work)">中途取消</button></div></div></article></div>
        <div v-else class="empty-state large-empty"><span>✧</span><strong>还没有作品</strong><small>先建立图纸用量清单，再把它加入作品管理。</small><button class="secondary-button" @click="navigate('charts')">去图纸用量</button></div>
      </section>

      <section v-else-if="active === 'restock'" class="page-content">
        <div class="page-intro"><div><h2>把缺的颜色攒起来，一次买齐</h2><p>补货建议可以修改；实际采购数量单独记录。</p></div><div class="button-row"><button class="secondary-button" @click="openReceipt">登记实际到货</button><button class="primary-button" @click="openPurchase">记录本次采购</button></div></div>
        <article class="panel restock-panel"><div class="panel-heading"><div><h3>待采购清单</h3><p>建议量按可用库存与安全库存计算，可逐项调整。</p></div><span class="count-label">{{ Object.values(restockQuantities).filter((qty) => qty > 0).length }} 项</span></div>
          <div v-if="inventory.length" class="table-wrap"><table><thead><tr><th class="select-cell"><span class="sr-only">选择</span></th><th>颜色</th><th>可用库存</th><th>建议补充</th><th>待采购数量</th></tr></thead><tbody><tr v-for="row in inventory" :key="row.id" :class="{ low: row.suggestedRestock > 0 }"><td class="select-cell"><input type="checkbox" :checked="selectedRestock.includes(row.id)" @change="toggleSelected(row.id)" /></td><td><span class="table-color"><i class="swatch" :style="{ background: row.hex }"></i><span><strong>{{ row.code }} {{ row.name }}</strong><small>{{ row.brandName }}</small></span></span></td><td>{{ row.available.toLocaleString() }} 颗</td><td><span v-if="row.suggestedRestock" class="warning-text">{{ row.suggestedRestock }} 颗</span><span v-else class="muted">—</span></td><td><input class="table-input" type="number" min="0" step="1" :value="restockQuantities[row.id] ?? 0" @change="saveRestock(row, $event)" /> 颗</td></tr></tbody></table></div>
          <div v-else class="inline-empty">先添加颜色和库存，系统才能给出补货建议。</div>
        </article>
        <article class="panel purchase-history"><div class="panel-heading"><div><h3>采购记录</h3><p>采购数量不会立即计入库存</p></div></div><div v-if="purchases.length" class="compact-list"><div v-for="line in purchases" :key="line.id" class="compact-row"><span class="movement-mark purchase-mark">↗</span><span class="row-main"><strong>{{ line.colorLabel }}</strong><small>{{ dateLabel(line.orderDate) }} · 已到 {{ line.receivedQuantity }} / {{ line.orderedQuantity }} 颗</small></span><span class="soft-tag" :class="line.outstanding ? 'partial' : 'received'">{{ line.outstanding ? '待到货 ' + line.outstanding : '已到齐' }}</span></div></div><div v-else class="inline-empty">还没有采购记录。</div></article>
      </section>

      <section v-else-if="active === 'stats'" class="page-content">
        <div class="page-intro"><div><h2>库存变化，一目了然</h2><p>当前统计按设备里已保存的库存流水计算。</p></div><span class="soft-tag">本机统计</span></div>
        <div class="metrics-grid three"><article class="metric-card"><span class="metric-icon mint">▦</span><div><small>当前库存</small><strong>{{ totalPieces.toLocaleString() }}</strong><span>颗</span></div></article><article class="metric-card"><span class="metric-icon peach">↓</span><div><small>最近记录的消耗</small><strong>{{ totalUse.toLocaleString() }}</strong><span>颗</span></div></article><article class="metric-card"><span class="metric-icon lilac">✧</span><div><small>保存的图纸用量</small><strong>{{ charts.reduce((sum, chart) => sum + chart.total, 0).toLocaleString() }}</strong><span>颗（预计）</span></div></article></div>
        <article class="panel"><div class="panel-heading"><div><h3>颜色库存分布</h3><p>可用数量包含已预留数量的扣除</p></div></div><div v-if="inventory.length" class="bar-list"><div v-for="row in [...inventory].sort((a,b)=>b.onHand-a.onHand).slice(0,10)" :key="row.id" class="bar-row"><span class="bar-label"><i class="swatch" :style="{ background: row.hex }"></i>{{ row.code }}</span><div class="bar-track"><span class="bar-fill" :style="{ width: `${Math.max(2, row.onHand / Math.max(totalPieces, 1) * 100)}%`, background: row.hex }"></span></div><strong>{{ row.onHand.toLocaleString() }}</strong></div></div><div v-else class="inline-empty">录入库存后会显示颜色分布。</div></article>
        <article class="panel"><div class="panel-heading"><div><h3>全部库存流水</h3><p>最近优先</p></div></div><div v-if="movements.length" class="compact-list"><div v-for="movement in movements" :key="movement.id" class="compact-row"><span class="movement-mark" :class="movement.quantityDelta > 0 ? 'positive' : 'negative'">{{ movement.quantityDelta > 0 ? '＋' : '−' }}</span><span class="row-main"><strong>{{ movement.colorLabel }} · {{ movementLabel(movement.type) }}</strong><small>{{ movement.reason }} · {{ new Date(movement.occurredAt).toLocaleString('zh-CN') }}</small></span><span class="row-value" :class="movement.quantityDelta > 0 ? 'positive-text' : 'negative-text'">{{ movement.quantityDelta > 0 ? '+' : '' }}{{ movement.quantityDelta }}</span></div></div><div v-else class="inline-empty">暂无库存流水。</div></article>
      </section>

      <section v-else class="page-content">
        <div class="page-intro"><div><h2>把这台设备的数据保存下来</h2><p>备份文件只保存在你选择的位置，不会上传到 GitHub。</p></div><span class="local-badge"><span class="status-dot"></span>无需登录</span></div>
        <div class="backup-grid"><article class="panel backup-card"><div class="backup-icon mint">↥</div><h3>导出备份</h3><p>把当前库存、采购、到货、图纸用量和作品记录保存为 JSON 文件。关闭浏览器不会清除这些数据；清理网站数据、换手机或重装浏览器前，请先导出。</p><button class="primary-button" @click="exportData">导出 JSON 备份</button></article><article class="panel backup-card"><div class="backup-icon lilac">↧</div><h3>恢复备份</h3><p>选择之前导出的备份文件，将数据恢复到这台设备。恢复会替换当前本机数据，建议先导出当前版本。</p><input ref="importInput" class="visually-hidden" type="file" accept="application/json,.json" @change="importData" /><button class="secondary-button" :disabled="busy" @click="importInput?.click()">{{ busy ? '正在恢复…' : '选择备份文件' }}</button></article></div>
        <div class="notice-card"><strong>请留意</strong><p>库存保存在手机浏览器的本地网站数据中。单独关闭浏览器通常不会影响记录，但清除网站数据或设备损坏可能导致数据丢失。浏览器和 GitHub 不会自动为本地库存做备份。</p><div class="persist-row"><span>{{ persistentStorage === null ? '正在检查本地数据保护状态…' : persistentStorage ? '浏览器已标记长期保留（仍需备份）' : '浏览器未确认长期保留，请定期备份' }}</span><button class="secondary-button" @click="requestPersistentStorage">申请长期保留</button></div></div>
      </section>
    </main>

    <div v-if="mobileMoreOpen" class="mobile-more-menu"><button @click="navigate('stats')"><span>▤</span>统计报表</button><button @click="navigate('settings')"><span>↥</span>数据备份</button></div>
    <nav class="mobile-nav" aria-label="手机主导航"><button v-for="item in sections.slice(0, 5)" :key="item.id" :class="{ active: active === item.id }" @click="navigate(item.id)"><span>{{ item.icon }}</span><small>{{ item.label }}</small></button><button :class="{ active: active === 'stats' || active === 'settings' }" :aria-expanded="mobileMoreOpen" @click="mobileMoreOpen = !mobileMoreOpen"><span>···</span><small>更多</small></button></nav>
    <div v-if="toastMessage" class="toast" role="status">{{ toastMessage }}</div>

    <div v-if="dialog" class="modal-backdrop" @click.self="closeDialog" @keydown.esc="closeDialog">
      <section class="modal" role="dialog" aria-modal="true" :aria-labelledby="`${dialog}-title`">
        <header class="modal-header"><div><p class="eyebrow">{{ dialog === 'purchase' ? 'PROCUREMENT' : dialog === 'receipt' ? 'RECEIVING' : 'BEADTRACKER' }}</p><h2 :id="`${dialog}-title`">{{ ({ color: '添加颜色和库存', 'edit-color': '编辑颜色资料', adjust: '调整库存', chart: '新建图纸用量', work: '添加作品', settle: '记录实际消耗', purchase: '批量记录采购', receipt: '批量登记实际到货' } as Record<string,string>)[dialog] }}</h2></div><button class="close-button" aria-label="关闭" @click="closeDialog">×</button></header>
        <p v-if="errorMessage" class="error-message" role="alert">{{ errorMessage }}</p>

        <form v-if="dialog === 'color'" class="form-stack" @submit.prevent="saveColor"><div class="form-grid"><label>品牌<input v-model="colorForm.brandName" required placeholder="例如：MARD" /></label><label>颜色编号<input v-model="colorForm.code" required placeholder="例如：A11" /></label><label>颜色名称<input v-model="colorForm.name" placeholder="例如：莓果红" /></label><label>显示颜色<span class="color-picker"><input v-model="colorForm.hex" type="color" /><code>{{ colorForm.hex }}</code></span></label><label>首次盘点数量（颗）<input v-model.number="colorForm.opening" type="number" min="0" step="1" /></label><label>安全库存（颗）<input v-model.number="colorForm.safetyStock" type="number" min="0" step="1" /></label></div><label>库存准确度<select v-model="colorForm.accuracy"><option value="exact">准确数量</option><option value="estimated">估算数量</option></select></label><div class="modal-actions"><button type="button" class="secondary-button" @click="closeDialog">取消</button><button class="primary-button" type="submit">保存颜色</button></div></form>

        <form v-else-if="dialog === 'edit-color'" class="form-stack" @submit.prevent="saveEdit"><div class="form-grid"><label>颜色名称<input v-model="editForm.name" required /></label><label>显示颜色<span class="color-picker"><input v-model="editForm.hex" type="color" /><code>{{ editForm.hex }}</code></span></label><label>安全库存（颗）<input v-model.number="editForm.safetyStock" type="number" min="0" step="1" /></label><label>库存准确度<select v-model="editForm.accuracy"><option value="exact">准确数量</option><option value="estimated">估算数量</option></select></label></div><div class="modal-actions"><button type="button" class="secondary-button" @click="closeDialog">取消</button><button class="primary-button" type="submit">保存修改</button></div></form>

        <form v-else-if="dialog === 'adjust'" class="form-stack" @submit.prevent="saveAdjust"><p class="modal-copy">{{ colorLabel(adjustForm.colorId) }} · 当前库存 {{ inventory.find((item) => item.id === adjustForm.colorId)?.onHand ?? 0 }} 颗</p><label>调整数量<input v-model.number="adjustForm.quantity" type="number" step="1" required placeholder="增加填正数，减少填负数" /><small>增加填写正数，减少填写负数。</small></label><label>调整原因<input v-model="adjustForm.reason" placeholder="例如：盘点发现多了 20 颗" /></label><div class="modal-actions"><button type="button" class="secondary-button" @click="closeDialog">取消</button><button class="primary-button" type="submit">保存调整</button></div></form>

        <form v-else-if="dialog === 'chart'" class="form-stack" @submit.prevent="saveChart"><label>图纸或作品名称<input v-model="chartForm.name" required placeholder="例如：小花胸针" /></label><div class="line-heading"><strong>颜色用量</strong><button type="button" class="text-button" @click="addChartLine">＋ 添加一行</button></div><div v-for="(line,index) in chartForm.lines" :key="index" class="entry-line"><select v-model="line.colorId" required><option value="" disabled>选择颜色</option><option v-for="color in inventory" :key="color.id" :value="color.id">{{ color.code }} {{ color.name }}</option></select><input v-model.number="line.quantity" type="number" min="1" step="1" required placeholder="用量" /><button v-if="chartForm.lines.length > 1" type="button" class="remove-button" aria-label="移除颜色行" @click="chartForm.lines.splice(index,1)">×</button></div><div class="notice-inline">这里只记录预计用量，不会扣减或预留库存。</div><div class="modal-actions"><button type="button" class="secondary-button" @click="closeDialog">取消</button><button class="primary-button" type="submit">保存用量</button></div></form>

        <form v-else-if="dialog === 'work'" class="form-stack" @submit.prevent="saveWork"><label>选择图纸用量<select v-model="workForm.chartId" required><option value="" disabled>选择一份用量清单</option><option v-for="chart in charts" :key="chart.id" :value="chart.id">{{ chart.name }} · {{ chart.total }} 颗</option></select></label><label>作品名称<input v-model="workForm.name" placeholder="不填则使用图纸名称" /></label><div class="notice-inline">开始制作时才会预留库存。</div><div class="modal-actions"><button type="button" class="secondary-button" @click="closeDialog">取消</button><button class="primary-button" type="submit">添加作品</button></div></form>

        <form v-else-if="dialog === 'settle' && activeWork" class="form-stack" @submit.prevent="saveSettle(false)"><p class="modal-copy">{{ activeWork.name }} · 默认按预计用量结算，可以逐项修改。</p><div v-for="line in activeWork.usages" :key="line.id" class="settle-row"><span><strong>{{ line.label }}</strong><small>预计 {{ line.plannedQuantity }} 颗</small></span><label><input v-model.number="actuals[line.id]" type="number" min="0" step="1" required /><small>实耗颗数</small></label></div><div class="modal-actions split-actions"><button type="button" class="secondary-button" @click="closeDialog">返回</button><button type="button" class="secondary-button danger-button" @click="saveSettle(true)">中途取消</button><button class="primary-button" type="submit">完成作品</button></div></form>

        <form v-else-if="dialog === 'purchase'" class="form-stack" @submit.prevent="savePurchase"><p class="modal-copy">新采购明细默认 1000 颗，可逐项修改；采购记录不会增加库存。</p><label>购买日期<input v-model="purchaseForm.orderedAt" type="date" required /></label><label>备注<input v-model="purchaseForm.note" placeholder="可填店铺或订单号" /></label><div class="line-heading three-cols"><strong>颜色</strong><strong>采购数量（颗）</strong><strong>单价</strong></div><div v-for="(line,index) in purchaseForm.lines" :key="index" class="entry-line three-cols"><select v-model="line.colorId" required><option value="" disabled>选择颜色</option><option v-for="color in inventory" :key="color.id" :value="color.id">{{ color.code }} {{ color.name }}</option></select><input v-model.number="line.quantity" type="number" min="1" step="1" required /><input v-model.number="line.unitPrice" type="number" min="0" step="0.01" placeholder="选填" /></div><button type="button" class="text-button align-left" @click="addPurchaseLine">＋ 添加颜色</button><div class="modal-actions"><button type="button" class="secondary-button" @click="closeDialog">取消</button><button class="primary-button" type="submit">保存采购记录</button></div></form>

        <form v-else-if="dialog === 'receipt'" class="form-stack" @submit.prevent="saveReceipt"><p class="modal-copy">填写本次实际收到的数量；允许部分到货或数量与采购单不一致。</p><label>补充日期<input v-model="receiptForm.receivedAt" type="date" required /></label><label>备注<input v-model="receiptForm.note" placeholder="可填快递或包裹信息" /></label><div class="line-heading three-cols"><strong>颜色</strong><strong>实到数量（颗）</strong><strong>关联采购（可选）</strong></div><div v-for="(line,index) in receiptForm.lines" :key="index" class="entry-line three-cols receipt-line"><select v-model="line.colorId" required @change="line.purchaseLineId = null"><option value="" disabled>选择颜色</option><option v-for="color in inventory" :key="color.id" :value="color.id">{{ color.code }} {{ color.name }}</option></select><input v-model.number="line.quantity" type="number" min="1" step="1" required placeholder="填写实收" /><select v-model="line.purchaseLineId"><option :value="null">不关联</option><option v-for="purchase in outstandingPurchaseLines.filter((item) => item.colorId === line.colorId)" :key="purchase.id" :value="purchase.id">{{ purchase.orderDate }} · 还差 {{ purchase.outstanding }}</option></select></div><button type="button" class="text-button align-left" @click="addReceiptLine">＋ 添加颜色</button><div class="notice-inline">只有确认到货后，库存才会按实收数量增加。</div><div class="modal-actions"><button type="button" class="secondary-button" @click="closeDialog">取消</button><button class="primary-button" type="submit">确认到货并更新库存</button></div></form>
      </section>
    </div>
  </div>
</template>
