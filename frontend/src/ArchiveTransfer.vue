<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import api from './api'

const props = defineProps<{ categories: any[], defaultCategory?: number }>()
const emit = defineEmits<{ completed: [categoryId: number] }>()
const importOpen = ref(false), exportOpen = ref(false), busy = ref(false), exporting = ref(false)
const selectedFile = ref<File|null>(null), fileInput = ref<HTMLInputElement>(), preview = ref<any>(null)
const categoryId = ref<number>(), exportCategoryId = ref<number>(), imageMode = ref('thumbnail'), duplicateMode = ref('skip')
const uploadPercent = ref(0), previewPage = ref(1), results = ref<any[]>([]), errorMessage = ref('')
const progress = reactive({ processed: 0, imported: 0, skipped: 0, failed: 0 })
const finished = computed(() => !!preview.value && progress.processed === preview.value.total)
const percentage = computed(() => preview.value ? Math.round(progress.processed / preview.value.total * 100) : 0)
function resetPreview() {
  preview.value = null; results.value = []; errorMessage.value = ''; previewPage.value = 1
  Object.assign(progress, {processed:0,imported:0,skipped:0,failed:0})
}
function openImport() {
  if (!preview.value) categoryId.value = props.defaultCategory
  importOpen.value = true
}
function openExport() { exportCategoryId.value = props.defaultCategory; exportOpen.value = true }
defineExpose({ openImport, openExport })
function chooseZip(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]; input.value = ''
  if (!file) return
  if (!/\.zip$/i.test(file.name)) return ElMessage.warning('请选择 ZIP 文件')
  if (file.size > 512 * 1024 * 1024) return ElMessage.warning('ZIP 最大支持 512 MB')
  selectedFile.value = file; resetPreview()
}
async function errorText(error: any): Promise<string> {
  let data = error.response?.data
  if (data instanceof Blob) { try { data = JSON.parse(await data.text()) } catch {} }
  return typeof data?.detail === 'string' ? data.detail : '请求失败，请检查网络后重试'
}
async function inspectZip() {
  if (!categoryId.value || !selectedFile.value) return ElMessage.warning('请选择目标分类和 ZIP 文件')
  busy.value = true; uploadPercent.value = 0; errorMessage.value = ''
  const form = new FormData(); form.append('category_id', String(categoryId.value)); form.append('file', selectedFile.value)
  try {
    const { data } = await api.post('/api/v1/archives/preview', form, {
      onUploadProgress: event => { if (event.total) uploadPercent.value = Math.round(event.loaded / event.total * 100) }
    })
    preview.value = data
  } catch (error) { errorMessage.value = await errorText(error) }
  finally { busy.value = false }
}
async function startImport() {
  if (!preview.value || !categoryId.value) return
  busy.value = true; errorMessage.value = ''
  try {
    while (progress.processed < preview.value.total) {
      const { data } = await api.post(`/api/v1/archives/import/${preview.value.token}`, {
        start: progress.processed, limit: 20, duplicate_mode: duplicateMode.value
      })
      const merged = new Map(results.value.map(item => [item.index, item]))
      for (const item of data.items) merged.set(item.index, item)
      results.value = Array.from(merged.values()).sort((a,b) => a.index - b.index)
      Object.assign(progress, {processed:data.processed,imported:data.imported,skipped:data.skipped,failed:data.failed})
    }
    ElMessage.success(`导入完成：成功 ${progress.imported}，跳过 ${progress.skipped}，失败 ${progress.failed}`)
  } catch (error) { errorMessage.value = `${await errorText(error)}。可点击“继续导入”，已处理条目不会重复提交。` }
  finally { busy.value = false; emit('completed', categoryId.value) }
}
function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob), anchor = document.createElement('a')
  anchor.href = url; anchor.download = filename; document.body.appendChild(anchor); anchor.click(); anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 30000)
}
function downloadReport() {
  saveBlob(new Blob([JSON.stringify({category_id:categoryId.value, ...progress, items:results.value}, null, 2)], {type:'application/json'}), 'zip-import-report.json')
}
async function exportZip() {
  if (!exportCategoryId.value) return ElMessage.warning('请选择导出分类')
  exporting.value = true
  try {
    const { data } = await api.get('/api/v1/archives/export', {
      params:{category_id:exportCategoryId.value,image_mode:imageMode.value}, responseType:'blob'
    })
    const name = props.categories.find(c => c.id === exportCategoryId.value)?.name || 'category'
    saveBlob(data, `${name.replace(/[<>:"/\\|?*]/g,'_')}_${imageMode.value}.zip`)
    exportOpen.value = false
  } catch (error) { ElMessage.error(await errorText(error)) }
  finally { exporting.value = false }
}
</script>

<template>
  <el-dialog v-model="importOpen" title="导入 ZIP" width="760px" class="archive-dialog"
    :show-close="!busy" :close-on-click-modal="!busy" :close-on-press-escape="!busy">
    <el-alert title="同一目录下的同名图片和 TXT 自动配对；直接保存，不会调用 AI 反推。" type="info" :closable="false"/>
    <el-form label-position="top" class="archive-form">
      <el-form-item label="目标分类">
        <el-select v-model="categoryId" placeholder="选择导入分类" :disabled="busy || progress.processed > 0" @change="resetPreview" style="width:100%">
          <el-option v-for="c in categories" :key="c.id" :label="c.name" :value="c.id"/>
        </el-select>
      </el-form-item>
      <el-form-item label="ZIP 文件">
        <div class="archive-file"><el-button :disabled="busy" @click="fileInput?.click()">选择 ZIP</el-button><span>{{selectedFile?.name || '最大 512 MB；TXT 使用 UTF-8，图片支持 JPG / PNG / WEBP'}}</span></div>
        <input ref="fileInput" type="file" accept=".zip,application/zip" hidden @change="chooseZip"/>
      </el-form-item>
      <el-form-item v-if="preview" label="重复项处理">
        <el-radio-group v-model="duplicateMode" :disabled="busy || progress.processed > 0">
          <el-radio value="skip">跳过相同图片和提示词（默认）</el-radio>
          <el-radio value="new">仍然新增，不覆盖已有素材</el-radio>
        </el-radio-group>
      </el-form-item>
    </el-form>
    <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" show-icon/>
    <div v-if="busy && !preview" class="archive-progress"><p>{{uploadPercent < 100 ? '正在上传 ZIP…' : '正在校验图片与提示词…'}}</p><el-progress :percentage="uploadPercent"/></div>
    <template v-if="preview">
      <div class="archive-summary">共 {{preview.total}} 条 · 可导入 {{preview.valid}} 条 · 重复 {{preview.duplicates}} 条 · 配对提示 {{preview.warnings}} 条</div>
      <el-table :data="preview.entries.slice((previewPage-1)*20, previewPage*20)" max-height="270" size="small">
        <el-table-column prop="name" label="文件名（图片与 TXT 同名）" min-width="180" show-overflow-tooltip/>
        <el-table-column label="配对" width="120"><template #default="s">{{s.row.has_image ? '图片' : ''}}{{s.row.has_image && s.row.has_prompt ? ' + ' : ''}}{{s.row.has_prompt ? 'TXT' : ''}}</template></el-table-column>
        <el-table-column label="校验结果" min-width="200"><template #default="s"><span :class="{'archive-error':s.row.error}">{{s.row.error || (s.row.duplicate ? '重复 · ' : '') + (s.row.warning || '配对完整')}}</span></template></el-table-column>
      </el-table>
      <el-pagination v-if="preview.total > 20" v-model:current-page="previewPage" :page-size="20" :total="preview.total" layout="prev, pager, next" small/>
      <div v-if="progress.processed || busy" class="archive-progress">
        <el-progress :percentage="percentage" :status="finished ? (progress.failed ? 'warning' : 'success') : undefined"/>
        <p>{{progress.processed}} / {{preview.total}} · 成功 {{progress.imported}} · 跳过 {{progress.skipped}} · 失败 {{progress.failed}}</p>
      </div>
      <el-table v-if="results.some(r=>r.status==='failed')" :data="results.filter(r=>r.status==='failed').slice(0,20)" max-height="180" size="small"><el-table-column prop="name" label="失败文件"/><el-table-column prop="message" label="原因"/></el-table>
    </template>
    <template #footer>
      <div class="archive-actions">
        <el-button :disabled="busy" @click="importOpen=false">关闭</el-button>
        <el-button v-if="results.length" @click="downloadReport">下载结果清单</el-button>
        <el-button v-if="!preview" type="primary" :loading="busy" :disabled="!categoryId || !selectedFile" @click="inspectZip">上传并预览</el-button>
        <el-button v-else-if="!finished" type="primary" :loading="busy" :disabled="!preview.valid" @click="startImport">{{progress.processed ? '继续导入' : '确认导入'}}</el-button>
        <el-button v-else @click="selectedFile=null; resetPreview()">导入其他 ZIP</el-button>
      </div>
    </template>
  </el-dialog>
  <el-dialog v-model="exportOpen" title="按分类导出 ZIP" width="500px" :show-close="!exporting" :close-on-click-modal="!exporting" :close-on-press-escape="!exporting">
    <el-form label-position="top">
      <el-form-item label="导出分类"><el-select v-model="exportCategoryId" :disabled="exporting" placeholder="选择分类" style="width:100%"><el-option v-for="c in categories" :key="c.id" :label="`${c.name}（${c.asset_count} 条）`" :value="c.id"/></el-select></el-form-item>
      <el-form-item label="图片规格"><el-radio-group v-model="imageMode" :disabled="exporting"><el-radio value="thumbnail">缩略图（体积更小）</el-radio><el-radio value="original">已存原图</el-radio></el-radio-group></el-form-item>
    </el-form>
    <p class="archive-help">ZIP 包含同名图片与 UTF-8 TXT；纯提示词只有 TXT。导出该分类全部素材，不受当前搜索条件影响。已存原图指服务器保存的压缩图片，不会恢复上传前的分辨率。</p>
    <template #footer><el-button :disabled="exporting" @click="exportOpen=false">取消</el-button><el-button type="primary" :loading="exporting" @click="exportZip">{{exporting ? '正在打包…' : '下载 ZIP'}}</el-button></template>
  </el-dialog>
</template>

<style scoped>
.archive-form{margin-top:18px}.archive-file{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.archive-file span,.archive-help{font-size:12px;color:#6b7280;line-height:1.7;overflow-wrap:anywhere}.archive-summary{padding:14px 0;font-size:13px;font-weight:600;color:#635478}.archive-error{color:#dc2626}.archive-progress{margin-top:18px}.archive-progress p{font-size:12px;color:#6b7280}.archive-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px}.archive-actions .el-button+.el-button{margin-left:0}.el-pagination{margin-top:12px}
</style>
<style>
.archive-dialog.el-dialog{display:flex;flex-direction:column;max-height:calc(100dvh - 32px);margin:16px auto!important}.archive-dialog .el-dialog__body{min-height:0;overflow-y:auto}.archive-dialog .el-dialog__header,.archive-dialog .el-dialog__footer{flex:none}
</style>
