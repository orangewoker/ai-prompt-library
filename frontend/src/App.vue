<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { CopyDocument, Collection, DataAnalysis, FolderOpened, Monitor, Picture, Setting, Upload, VideoPlay, Files, Connection, RefreshRight, Refresh, Search, Plus, Delete, Edit, Download, MagicStick, User, Key, ArrowDown } from '@element-plus/icons-vue'
import api from './api'
import ArchiveTransfer from './ArchiveTransfer.vue'

const archiveTransfer = ref<InstanceType<typeof ArchiveTransfer>>()
async function archiveCompleted(categoryId:number){ filters.category_id=categoryId; localStorage.setItem('vpl_asset_category_id',String(categoryId)); await loadCategories(); await loadAssets() }

type Page = 'dashboard'|'assets'|'random'|'categories'|'providers'|'profiles'|'jobs'|'backup'|'users'|'settings'
const loggedIn = ref(!!localStorage.getItem('vpl_token')); const loginForm = reactive({ username: 'admin', password: 'change-this-password' }); const loading = ref(false)
const currentUser = ref<any>(JSON.parse(localStorage.getItem('vpl_user') || '{"username":"管理员","role":"admin"}')); const page = ref<Page>('dashboard'); const categories = ref<any[]>([]); const assets = ref<any[]>([]); const total = ref(0); const providers = ref<any[]>([]); const profiles = ref<any[]>([]); const jobs = ref<any[]>([]); const users = ref<any[]>([]); const jobTimer = ref<number | undefined>(); const avatarRef = ref<HTMLInputElement>(); const avatarFile = ref<File | null>(null)
const jobProgress = reactive({ total: 0, completed: 0, active: 0, failed: 0, percentage: 0, current: null as any })
const savedCategoryId = Number(localStorage.getItem('vpl_asset_category_id') || 0)
const filters = reactive({ category_id: Number.isInteger(savedCategoryId) && savedCategoryId > 0 ? savedCategoryId : undefined, search: '', status: '' }); const drawer = ref(false); const selected = ref<any>(null); const uploadRef = ref<HTMLInputElement>(); const folderRef = ref<HTMLInputElement>(); const contentRef = ref<HTMLElement>(); const assetsLoading = ref(false); const assetsPage = ref(1); const assetsHasMore = ref(true); const assetsPageSize = 60
const batchMode = ref(false); const batchIds = ref<number[]>([]); const batchTarget = ref<number>(); const batchBusy = ref(false)
const allLoadedSelected = computed(() => assets.value.length > 0 && assets.value.every(a => batchIds.value.includes(a.id)))
function toggleBatchAsset(id:number){
  if(batchBusy.value)return
  if(batchIds.value.includes(id))batchIds.value=batchIds.value.filter(value=>value!==id)
  else if(batchIds.value.length>=500)ElMessage.warning('每次最多选择 500 条素材')
  else batchIds.value.push(id)
}
function toggleLoadedAssets(){
  if(batchBusy.value)return
  if(allLoadedSelected.value)batchIds.value=[]
  else { batchIds.value=assets.value.slice(0,500).map(a=>a.id); if(assets.value.length>500)ElMessage.warning('已选择前 500 条已加载素材') }
}
function toggleBatchMode(){ if(batchBusy.value)return; batchMode.value=!batchMode.value; batchIds.value=[] }
watch(page, () => { batchMode.value=false; batchIds.value=[] })
watch(() => [filters.category_id, filters.search, filters.status], () => { batchIds.value=[] })
async function runBatch(action:'move'|'delete'){
  if(batchBusy.value||assetsLoading.value||!batchIds.value.length)return
  if(action==='move'&&!batchTarget.value)return ElMessage.warning('请选择目标分类')
  const ids=[...batchIds.value]; const target=batchTarget.value
  batchBusy.value=true
  try {
    const targetName=categories.value.find(c=>c.id===target)?.name || ''
    await ElMessageBox.confirm(action==='delete'?`确定永久删除选中的 ${ids.length} 条素材吗？图片和提示词不可恢复。`:`将选中的 ${ids.length} 条素材移动到“${targetName}”？`,action==='delete'?'批量删除':'批量移动',{type:'warning',confirmButtonText:action==='delete'?'确认删除':'确认移动',cancelButtonText:'取消'})
    const {data}=await api.post('/api/v1/assets/batch',{asset_ids:ids,action,...(action==='move'?{category_id:target}:{})})
    batchIds.value=[]
    ElMessage.success(`已${action==='delete'?'删除':'移动'} ${data.count} 条素材`)
    if(data.cleanup_failed)ElMessage.warning(`有 ${data.cleanup_failed} 个文件未能清理，请管理员查看服务日志`)
    await Promise.all([loadAssets(),loadCategories(),loadJobs()])
  } catch(e:any){ if(e!=='cancel'&&e!=='close')ElMessage.error(e.response?.data?.detail||'批量操作失败，请刷新后确认素材状态') }
  finally { batchBusy.value=false }
}
const uploadForm = reactive({ category_id: undefined as number|undefined, provider_id: undefined as number|undefined, model_name: '', prompt_profile_id: undefined as number|undefined, mode: 'analyze', prompt_text: '' }); const uploadFiles = ref<File[]>([]); const randomForm = reactive({ category_ids: [] as number[], count: 1, seed: 0 }); const randomItems = ref<any[]>([])
const dialogs = reactive({ category: false, provider: false, profile: false, user: false, comfyKey: false, manualPrompt: false, reanalyze: false, generateImage: false }); const categoryForm = reactive({ id: 0, name: '', description: '', sort_order: 0, enabled: true }); const providerForm = reactive({ id: 0, name: '', base_url: 'http://host.docker.internal:1234/v1', api_key: '', models: [] as string[], template_role: 'user', enabled: true }); const profileForm = reactive({ id: 0, name: '', system_prompt: '', temperature: .2, max_tokens: 1200, enabled: true }); const userForm = reactive({ id: 0, username: '', password: '', role: 'user', enabled: true, avatar_url: '', category_ids: [] as number[] }); const settingsForm = reactive({ comfyui_api_key: '', masked: '' }); const comfyKeys = ref<any[]>([]); const comfyKeyForm = reactive({ id: 0, name: '', key: '', enabled: true, category_ids: [] as number[] })
const manualPromptForm = reactive({ category_id: undefined as number|undefined, prompt_text: '' }); const manualPromptImage = ref<File|null>(null); const manualPromptImageRef = ref<HTMLInputElement>(); const detailImageRef = ref<HTMLInputElement>(); const selectedOriginal = ref<any>(null); const reanalyzeTarget = ref<any>(null); const reanalyzeForm = reactive({ provider_id: undefined as number|undefined, model_name: '', prompt_profile_id: undefined as number|undefined }); const submitting = ref(false)
const generateTarget = ref<any>(null); const generateForm = reactive({ provider_id: undefined as number|undefined, model_name: '' }); const generating = ref(false); const savingGenerated = ref(false); const generatedBlob = ref<Blob|null>(null); const generatedUrl = ref(''); const generatedPrompt = ref(''); const generatedModel = ref('')
const nav = [{id:'dashboard',label:'仪表盘',icon:Monitor},{id:'assets',label:'素材库',icon:Picture},{id:'random',label:'随机提示词',icon:MagicStick},{id:'categories',label:'分类管理',icon:Collection},{id:'providers',label:'AI 服务管理',icon:Connection,admin:true},{id:'profiles',label:'系统提示词模板',icon:Files,admin:true},{id:'jobs',label:'分析任务',icon:DataAnalysis,admin:true},{id:'backup',label:'导入导出',icon:FolderOpened,admin:true},{id:'users',label:'账号管理',icon:User,admin:true},{id:'settings',label:'系统设置',icon:Setting,admin:true}]
const visibleNav = computed(() => nav.filter(item => !item.admin || currentUser.value.role === 'admin'))
const currentLabel = computed(() => visibleNav.value.find(n=>n.id===page.value)?.label || '')
const availableUploadModels = computed(() => providers.value.find(p=>p.id===uploadForm.provider_id)?.models || [])
const availableReanalyzeModels = computed(() => providers.value.find(p=>p.id===reanalyzeForm.provider_id)?.models || [])
const availableGenerateModels = computed(() => providers.value.find(p=>p.id===generateForm.provider_id)?.models || [])
const avatarPreviewUrl = computed(() => avatarFile.value ? URL.createObjectURL(avatarFile.value) : '')
watch(avatarPreviewUrl, (_next, previous) => { if(previous)URL.revokeObjectURL(previous) })
watch(() => uploadFiles.value.length, count => { if(count !== 1 && uploadForm.mode === 'manual'){ uploadForm.mode='analyze'; uploadForm.prompt_text='' } })
watch(() => dialogs.generateImage, opened => { if(!opened)clearGeneratedImage() })
const statusLabel = (status:string) => ({completed:'已完成',saved:'已保存',unprocessed:'待分析',pending:'排队中',processing:'分析中',failed:'失败'} as Record<string,string>)[status] || status
const assetLabel = (asset:any) => asset.original_filename || asset.prompt_text?.trim().slice(0,60) || '无标题素材'
const currentJobs = computed(() => {
  const seen = new Set<number>()
  return jobs.value.filter((job:any) => {
    if(seen.has(job.asset_id))return false
    seen.add(job.asset_id)
    return true
  })
})
const failedJobs = computed(() => currentJobs.value.filter((job:any)=>job.status==='failed'))
const adminPages = new Set<Page>(['providers','profiles','jobs','backup','users','settings'])
watch(() => currentUser.value.role, role => { if(role !== 'admin' && adminPages.has(page.value)) page.value='dashboard' })
const imageUrl = (u:string) => u?.startsWith('http') ? u : u
async function login(){ loading.value=true; try { const {data}=await api.post('/api/v1/auth/login', loginForm); localStorage.setItem('vpl_token',data.access_token); currentUser.value={username:data.username,role:data.role,user_id:data.user_id,avatar_url:data.avatar_url,category_ids:data.category_ids}; localStorage.setItem('vpl_user',JSON.stringify(currentUser.value)); loggedIn.value=true; await bootstrap() } catch(e:any){ ElMessage.error(e.response?.data?.detail || '登录失败') } finally {loading.value=false} }
function logout(){ localStorage.removeItem('vpl_token'); localStorage.removeItem('vpl_user'); if(jobTimer.value)window.clearInterval(jobTimer.value); jobTimer.value=undefined; page.value='dashboard'; loggedIn.value=false }
function handleAuthExpired(){ if(loggedIn.value){ logout(); ElMessage.warning('登录已过期，请重新登录') } }
async function bootstrap(){ await Promise.allSettled([loadCategories(),loadProviders(),loadProfiles(),loadUsers(),loadSettings(),loadJobs()]); await loadAssets(); if(!jobTimer.value) jobTimer.value=window.setInterval(()=>{ loadJobs(); refreshActiveAssets() },4000) }
async function loadCategories(){
  categories.value=(await api.get('/api/v1/categories')).data
  if(filters.category_id && !categories.value.some(category=>category.id===filters.category_id)){
    filters.category_id=undefined
    localStorage.removeItem('vpl_asset_category_id')
  }
}
async function loadProviders(){ providers.value=(await api.get('/api/v1/providers')).data }
async function loadProfiles(){ profiles.value=(await api.get('/api/v1/prompt-profiles')).data }
async function loadAssets(reset=true){
  if(assetsLoading.value)return
  if(reset){ batchIds.value=[]; assetsPage.value=1; assetsHasMore.value=true }
  if(!assetsHasMore.value)return
  assetsLoading.value=true
  try {
    const {data}=await api.get('/api/v1/assets',{params:{...filters,page:assetsPage.value,page_size:assetsPageSize}})
    if(reset)assets.value=data.items
    else assets.value.push(...data.items)
    total.value=data.total
    assetsPage.value=data.page+1
    assetsHasMore.value=assets.value.length<data.total
  } finally { assetsLoading.value=false }
}
let refreshingActiveAssets=false; let activeRefreshOffset=0
async function refreshActiveAssets(){
  if(refreshingActiveAssets || !loggedIn.value)return
  const waiting=assets.value.filter(a=>a.status==='pending'||a.status==='processing')
  if(!waiting.length){activeRefreshOffset=0; return}
  activeRefreshOffset%=waiting.length
  const active=[...waiting.slice(activeRefreshOffset),...waiting.slice(0,activeRefreshOffset)].slice(0,20)
  activeRefreshOffset=(activeRefreshOffset+active.length)%waiting.length
  refreshingActiveAssets=true
  try {
    const results=await Promise.allSettled(active.map(a=>api.get(`/api/v1/assets/${a.id}`)))
    if(!loggedIn.value)return
    results.forEach(result=>{
      if(result.status!=='fulfilled')return
      const updated=result.value.data; const index=assets.value.findIndex(a=>a.id===updated.id)
      if(index>=0)assets.value[index]=updated
      if(drawer.value&&selected.value?.id===updated.id&&selectedOriginal.value&&selected.value.prompt_text===selectedOriginal.value.prompt_text&&selected.value.category_id===selectedOriginal.value.category_id){
        selected.value=JSON.parse(JSON.stringify(updated)); selectedOriginal.value=JSON.parse(JSON.stringify(updated))
      }
    })
  } finally { refreshingActiveAssets=false }
}
function changeAssetCategory(value?:number|string){
  if(value===undefined||value===null||value==='')localStorage.removeItem('vpl_asset_category_id')
  else localStorage.setItem('vpl_asset_category_id',String(value))
  loadAssets()
}
function handleContentScroll(e:Event){
  if(page.value!=='assets'||batchBusy.value||assetsLoading.value||!assetsHasMore.value)return
  const element=e.currentTarget as HTMLElement
  if(element.scrollHeight-element.scrollTop-element.clientHeight<500)loadAssets(false)
}
async function loadJobs(){ try { jobs.value=(await api.get('/api/v1/jobs')).data; const current=currentJobs.value; jobProgress.total=current.length; jobProgress.completed=current.filter((j:any)=>j.status==='completed').length; jobProgress.active=current.filter((j:any)=>['pending','processing'].includes(j.status)).length; jobProgress.failed=current.filter((j:any)=>j.status==='failed').length; const percent=jobProgress.total?Math.floor(jobProgress.completed/jobProgress.total*100):0; jobProgress.percentage=jobProgress.failed?Math.min(percent,99):percent; jobProgress.current=current.find((j:any)=>j.status==='processing') || current.find((j:any)=>j.status==='pending') || null } catch {} }
async function reanalyzeJob(job:any){ try { const {data}=await api.get(`/api/v1/assets/${job.asset_id}`); openReanalyze(data) } catch(e:any){ ElMessage.error(e.response?.data?.detail||'无法加载素材') } }
async function loadUsers(){ if(currentUser.value.role!=='admin')return; users.value=(await api.get('/api/v1/users')).data }
async function loadSettings(){ if(currentUser.value.role!=='admin')return; const {data}=await api.get('/api/v1/settings'); settingsForm.masked=data.comfyui_api_key_masked; comfyKeys.value=(await api.get('/api/v1/comfyui-keys')).data }
async function saveSettings(){ if(!settingsForm.comfyui_api_key)return ElMessage.warning('请输入新的 ComfyUI 密钥'); await api.patch('/api/v1/settings',{comfyui_api_key:settingsForm.comfyui_api_key}); settingsForm.comfyui_api_key=''; await loadSettings(); ElMessage.success('默认 ComfyUI 密钥已更新') }
function editComfyKey(item?:any){ Object.assign(comfyKeyForm,item?{...item,key:'',category_ids:[...(item.category_ids||[])]}:{id:0,name:'',key:'',enabled:true,category_ids:[]}); dialogs.comfyKey=true }
async function saveComfyKey(){ if(!comfyKeyForm.name.trim())return ElMessage.warning('请输入密钥名称'); const body:any={name:comfyKeyForm.name,key:comfyKeyForm.key,enabled:comfyKeyForm.enabled,category_ids:comfyKeyForm.category_ids}; if(comfyKeyForm.id&&!comfyKeyForm.key)delete body.key; const response=comfyKeyForm.id?await api.patch(`/api/v1/comfyui-keys/${comfyKeyForm.id}`,body):await api.post('/api/v1/comfyui-keys',body); dialogs.comfyKey=false; await loadSettings(); if(response.data.key)await ElMessageBox.alert(`新密钥只显示一次：\n${response.data.key}`,'请立即复制保存',{confirmButtonText:'知道了'}); ElMessage.success('ComfyUI 密钥已保存') }
async function deleteComfyKey(item:any){ try{await ElMessageBox.confirm(`确定删除密钥「${item.name}」吗？`,'确认删除',{type:'warning'});await api.delete(`/api/v1/comfyui-keys/${item.id}`);await loadSettings()}catch(e:any){if(e!=='cancel')ElMessage.error(e.response?.data?.detail||'删除失败')} }
function handleUserMenu(command:string){ if(command==='logout')logout(); else page.value=command as Page }
function editUser(user?:any){ avatarFile.value=null; Object.assign(userForm,user?{...user,password:'',category_ids:[...user.category_ids]}:{id:0,username:'',password:'',role:'user',enabled:true,avatar_url:'',category_ids:[]}); dialogs.user=true }
function chooseAvatar(e:Event){ const file=(e.target as HTMLInputElement).files?.[0]; if(file)avatarFile.value=file }
async function saveUser(){ if(!userForm.username)return ElMessage.warning('请输入账号名'); if(!userForm.id&&!userForm.password)return ElMessage.warning('请输入初始密码'); const body:any={username:userForm.username,role:userForm.role,enabled:userForm.enabled,category_ids:userForm.category_ids}; if(userForm.password)body.password=userForm.password; let saved:any; if(userForm.id)saved=(await api.patch(`/api/v1/users/${userForm.id}`,body)).data; else saved=(await api.post('/api/v1/users',body)).data; let avatarUrl=saved.avatar_url; if(avatarFile.value){const form=new FormData();form.append('file',avatarFile.value);avatarUrl=(await api.post(`/api/v1/users/${saved.id}/avatar`,form)).data.avatar_url} if(saved.id===currentUser.value.user_id){currentUser.value={...currentUser.value,avatar_url:avatarUrl};localStorage.setItem('vpl_user',JSON.stringify(currentUser.value))} dialogs.user=false; await loadUsers(); ElMessage.success('账号已保存') }
async function deleteUser(user:any){ try{await ElMessageBox.confirm(`确定删除账号「${user.username}」吗？`,'确认删除',{type:'warning'});await api.delete(`/api/v1/users/${user.id}`);await loadUsers()}catch(e:any){if(e!=='cancel')ElMessage.error(e.response?.data?.detail||'删除失败')} }
function openAsset(a:any){ selected.value=JSON.parse(JSON.stringify(a)); selectedOriginal.value=JSON.parse(JSON.stringify(a)); drawer.value=true }
async function saveAsset(){ await api.patch(`/api/v1/assets/${selected.value.id}`,{prompt_text:selected.value.prompt_text,category_id:selected.value.category_id}); ElMessage.success('已保存'); drawer.value=false; await loadAssets() }
async function restore(){ await api.post(`/api/v1/assets/${selected.value.id}/restore`); selected.value.prompt_text=selected.value.ai_original_text; if(selectedOriginal.value)selectedOriginal.value.prompt_text=selected.value.ai_original_text; ElMessage.success('已恢复 AI 原文') }
function openReanalyze(asset:any){
  if(!asset.image_url)return ElMessage.warning('请先添加图片，再进行反推')
  if(drawer.value && selected.value?.id===asset.id && selectedOriginal.value && (selected.value.prompt_text!==selectedOriginal.value.prompt_text || selected.value.category_id!==selectedOriginal.value.category_id))return ElMessage.warning('请先保存当前修改，再重新分析')
  reanalyzeTarget.value=asset
  Object.assign(reanalyzeForm,{provider_id:asset.provider_id || undefined,model_name:asset.model_name || '',prompt_profile_id:asset.prompt_profile_id || profiles.value.find(p=>p.enabled)?.id})
  dialogs.reanalyze=true
}
function chooseReanalyzeProvider(){ reanalyzeForm.model_name=''; if(availableReanalyzeModels.value.length===1)reanalyzeForm.model_name=availableReanalyzeModels.value[0] }
async function submitReanalyze(){
  if(!reanalyzeForm.provider_id || !reanalyzeForm.model_name || !reanalyzeForm.prompt_profile_id)return ElMessage.warning('请选择 AI 服务、模型和分析模板')
  submitting.value=true
  try { await api.post(`/api/v1/assets/${reanalyzeTarget.value.id}/reanalyze`,reanalyzeForm); dialogs.reanalyze=false; drawer.value=false; ElMessage.success('已加入后台分析，旧提示词会保留到新结果完成'); await Promise.all([loadJobs(),loadAssets()]) }
  catch(e:any){ ElMessage.error(e.response?.data?.detail||'重新分析失败') } finally { submitting.value=false }
}
function clearGeneratedImage(){ if(generatedUrl.value)URL.revokeObjectURL(generatedUrl.value); generatedUrl.value=''; generatedBlob.value=null; generatedPrompt.value=''; generatedModel.value='' }
function openGenerateImage(asset:any){
  if(!asset.prompt_text?.trim())return ElMessage.warning('当前素材没有提示词，请先填写并保存')
  if(selectedOriginal.value && (asset.prompt_text!==selectedOriginal.value.prompt_text || asset.category_id!==selectedOriginal.value.category_id))return ElMessage.warning('请先保存当前修改，再生成图片')
  clearGeneratedImage(); generateTarget.value=JSON.parse(JSON.stringify(asset))
  const enabled=providers.value.filter(p=>p.enabled); Object.assign(generateForm,{provider_id:enabled.length===1?enabled[0].id:undefined,model_name:''})
  if(availableGenerateModels.value.length===1)generateForm.model_name=availableGenerateModels.value[0]
  dialogs.generateImage=true
}
function chooseGenerateProvider(){ generateForm.model_name=''; if(availableGenerateModels.value.length===1)generateForm.model_name=availableGenerateModels.value[0] }
async function generationError(e:any){
  if(e.response?.data instanceof Blob){ try{return JSON.parse(await e.response.data.text()).detail || '生成图片失败'}catch{return '生成图片失败'} }
  return e.response?.data?.detail || '生成图片失败，请检查服务配置'
}
async function submitGenerateImage(){
  if(!generateForm.provider_id || !generateForm.model_name)return ElMessage.warning('请选择生图服务和模型')
  generating.value=true
  try {
    const prompt=generateTarget.value.prompt_text
    const {data}=await api.post(`/api/v1/assets/${generateTarget.value.id}/generate-image`,{...generateForm,prompt_text:prompt},{responseType:'blob',timeout:310000})
    clearGeneratedImage(); generatedBlob.value=data; generatedUrl.value=URL.createObjectURL(data); generatedPrompt.value=prompt; generatedModel.value=generateForm.model_name
    ElMessage.success('图片已生成，可预览、下载或保存到素材库')
  } catch(e:any){ ElMessage.error(await generationError(e)) } finally { generating.value=false }
}
function generatedFile(){
  const blob=generatedBlob.value!
  const extension=blob.type==='image/jpeg'?'jpg':blob.type==='image/webp'?'webp':'png'
  return new File([blob],`generated_${Date.now()}.${extension}`,{type:blob.type})
}
function downloadGenerated(){ if(!generatedBlob.value)return; const a=document.createElement('a'); a.href=generatedUrl.value; a.download=generatedFile().name; a.click() }
async function saveGeneratedImage(target:'attach'|'new',force=false){
  if(!generatedBlob.value || !generateTarget.value)return
  savingGenerated.value=true
  try {
    const form=new FormData()
    if(target==='attach'){
      const latest=(await api.get(`/api/v1/assets/${generateTarget.value.id}`)).data
      if(latest.image_url)return ElMessage.warning('该素材已有图片，请选择另存为新素材')
      if(latest.prompt_text!==generatedPrompt.value)return ElMessage.warning('素材提示词已变化，请另存为新素材或重新生成')
      form.append('file',generatedFile()); form.append('force',String(force)); form.append('expected_prompt_text',generatedPrompt.value)
      const {data}=await api.post(`/api/v1/assets/${generateTarget.value.id}/image`,form)
      if(selected.value?.id===data.id){selected.value=JSON.parse(JSON.stringify(data)); selectedOriginal.value=JSON.parse(JSON.stringify(data))}
      ElMessage.success('图片已补充到当前素材，原提示词保持不变')
    } else {
      form.append('files',generatedFile()); form.append('category_id',String(generateTarget.value.category_id)); form.append('mode','manual'); form.append('prompt_text',generatedPrompt.value); form.append('force',String(force))
      const {data}=await api.post('/api/v1/assets/upload',form)
      if(data.duplicates?.length){
        savingGenerated.value=false
        try { await ElMessageBox.confirm('生成图片已存在，仍要另存为新素材吗？','重复图片',{type:'warning'}); await saveGeneratedImage(target,true) } catch{}
        return
      }
      if(!data.items?.length)throw new Error('没有保存素材')
      ElMessage.success(`已保存为新素材 #${data.items[0].id}，原素材未改变`)
    }
    dialogs.generateImage=false; await loadAssets()
  } catch(e:any){
    const detail=e.response?.data?.detail || ''
    if(target==='attach'&&e.response?.status===409&&!force&&detail.includes('图片已存在')){
      savingGenerated.value=false
      try { await ElMessageBox.confirm(`${detail}，仍要添加吗？`,'重复图片',{type:'warning'}); await saveGeneratedImage(target,true) } catch{}
    } else ElMessage.error(detail || '保存生成图片失败')
  } finally { savingGenerated.value=false }
}
async function deleteAsset(a=selected.value){ await ElMessageBox.confirm('删除后图片与提示词不可恢复，确定继续吗？','确认删除',{type:'warning'}); await api.delete(`/api/v1/assets/${a.id}`); drawer.value=false; ElMessage.success('已删除'); await loadAssets() }
async function chooseDetailImage(e:Event){ const input=e.target as HTMLInputElement; const file=input.files?.[0]; input.value=''; if(file)await addDetailImage(file) }
async function addDetailImage(file:File,force=false){
  const form=new FormData(); form.append('file',file); form.append('force',String(force))
  try { const {data}=await api.post(`/api/v1/assets/${selected.value.id}/image`,form); Object.assign(selected.value,{image_url:data.image_url,thumbnail_url:data.thumbnail_url,original_filename:data.original_filename,width:data.width,height:data.height}); ElMessage.success('图片已添加，提示词保持不变'); await loadAssets() }
  catch(e:any){ if(e.response?.status===409&&!force){ try { await ElMessageBox.confirm(`${e.response.data.detail}，仍然添加吗？`,'重复图片',{type:'warning'}); await addDetailImage(file,true) } catch{} } else ElMessage.error(e.response?.data?.detail||'添加图片失败') }
}
function chooseFiles(e:Event){ const input=e.target as HTMLInputElement; uploadFiles.value=Array.from(input.files||[]).filter(f=>/\.(jpe?g|png|webp)$/i.test(f.name)); input.value='' }
function pasteImage(e:ClipboardEvent){
  if(!loggedIn.value || page.value!=='assets')return
  const target=e.target
  if(target instanceof HTMLElement&&target.closest('input,textarea,[contenteditable="true"]'))return
  const clipboard=e.clipboardData
  if(!clipboard)return
  // Chrome/Edge 在从截图工具、微信等应用复制图片时，图片通常只出现在
  // DataTransferItem 中，clipboardData.files 可能是空的，因此两种格式都兼容。
  const itemFiles=Array.from(clipboard.items||[])
    .filter(item=>item.kind==='file'&&item.type.startsWith('image/'))
    .map(item=>item.getAsFile())
    .filter((file): file is File=>!!file)
  const files=itemFiles.length?itemFiles:Array.from(clipboard.files||[]).filter(file=>file.type.startsWith('image/'))
  if(files.length){
    e.preventDefault()
    uploadFiles.value.push(...files)
    ElMessage.success(`已加入 ${files.length} 张剪贴板图片`)
  }
}
function chooseUploadProvider(){ uploadForm.model_name=''; const models=availableUploadModels.value; if(models.length===1)uploadForm.model_name=models[0] }
async function upload(force=false){
  if(!uploadFiles.value.length)return ElMessage.warning('请先选择图片')
  if(!uploadForm.category_id)return ElMessage.warning('请选择素材分类')
  if(uploadForm.mode==='analyze'&&(!uploadForm.provider_id||!uploadForm.model_name||!uploadForm.prompt_profile_id))return ElMessage.warning('请选择 AI 服务、模型和分析模板')
  if(uploadForm.mode==='manual'&&(uploadFiles.value.length!==1||!uploadForm.prompt_text.trim()))return ElMessage.warning('单张图片需要填写提示词')
  const files=[...uploadFiles.value]; const form=new FormData()
  files.forEach(f=>form.append('files',f)); form.append('category_id',String(uploadForm.category_id)); form.append('mode',uploadForm.mode); form.append('force',String(force))
  if(uploadForm.mode==='manual')form.append('prompt_text',uploadForm.prompt_text)
  if(uploadForm.mode==='analyze'){form.append('provider_id',String(uploadForm.provider_id));form.append('model_name',uploadForm.model_name);form.append('prompt_profile_id',String(uploadForm.prompt_profile_id))}
  submitting.value=true
  try {
    const {data}=await api.post('/api/v1/assets/upload',form)
    if(data.errors?.length)ElMessage.warning(`${data.errors.length} 张图片无法保存，请检查文件格式`)
    if(data.duplicates.length&&!force){
      uploadFiles.value=data.duplicates.map((item:any)=>files[item.index]).filter(Boolean)
      if(data.items.length){ ElMessage.success(`已保存 ${data.items.length} 张`); await loadAssets() }
      try { await ElMessageBox.confirm(`发现 ${data.duplicates.length} 张重复图片。仍然上传吗？`,'重复图片',{confirmButtonText:'仍然上传',cancelButtonText:'跳过',type:'warning'}); await upload(true) } catch { uploadFiles.value=[] }
      return
    }
    if(!data.items.length)return ElMessage.warning('没有可保存的图片，请检查文件格式')
    ElMessage.success(uploadForm.mode==='analyze'?`已上传 ${data.items.length} 张并加入分析`:`已保存 ${data.items.length} 张`)
    uploadFiles.value=[]; uploadForm.prompt_text=''; await loadAssets(); page.value='assets'
  } catch(e:any){ ElMessage.error(e.response?.data?.detail||'上传失败') } finally { submitting.value=false }
}
function openManualPrompt(){ Object.assign(manualPromptForm,{category_id:filters.category_id || undefined,prompt_text:''}); manualPromptImage.value=null; dialogs.manualPrompt=true }
function chooseManualPromptImage(e:Event){ const input=e.target as HTMLInputElement; manualPromptImage.value=input.files?.[0] || null; input.value='' }
async function saveManualPrompt(force=false){
  if(!manualPromptForm.category_id)return ElMessage.warning('请选择素材分类')
  if(!manualPromptForm.prompt_text.trim())return ElMessage.warning('请输入提示词')
  const form=new FormData(); form.append('category_id',String(manualPromptForm.category_id)); form.append('mode','manual'); form.append('prompt_text',manualPromptForm.prompt_text); form.append('force',String(force))
  if(manualPromptImage.value)form.append('files',manualPromptImage.value)
  submitting.value=true
  try {
    const {data}=await api.post('/api/v1/assets/upload',form)
    if(data.duplicates.length&&!force){ try { await ElMessageBox.confirm('图片已存在，仍然保存这条素材吗？','重复图片',{type:'warning'}); await saveManualPrompt(true) } catch{}; return }
    if(!data.items.length)return ElMessage.warning('没有可保存的素材')
    dialogs.manualPrompt=false; ElMessage.success('提示词已保存'); await loadAssets()
  } catch(e:any){ ElMessage.error(e.response?.data?.detail||'保存失败') } finally { submitting.value=false }
}
function editCategory(c?:any){ Object.assign(categoryForm,c?{...c}:{id:0,name:'',description:'',sort_order:0,enabled:true}); dialogs.category=true }
async function saveCategory(){ if(categoryForm.id) await api.patch(`/api/v1/categories/${categoryForm.id}`,categoryForm); else await api.post('/api/v1/categories',categoryForm); dialogs.category=false; await loadCategories(); ElMessage.success('分类已保存') }
const deleteCategoryDialog = ref(false); const deletingCategory = ref<any>(null); const categoryMoveTarget = ref<number>(); const categoryDeleteBusy = ref(false)
const categoryMoveOptions = computed(() => categories.value.filter(c=>c.id!==deletingCategory.value?.id))
function deleteCategory(c:any){ deletingCategory.value={...c}; categoryMoveTarget.value=undefined; deleteCategoryDialog.value=true }
async function confirmDeleteCategory(){
  const source=deletingCategory.value
  if(!source||categoryDeleteBusy.value)return
  if(source.asset_count>0&&!categoryMoveTarget.value)return ElMessage.warning('请选择接收素材的分类')
  categoryDeleteBusy.value=true
  try {
    const {data}=await api.delete(`/api/v1/categories/${source.id}`,{params:categoryMoveTarget.value?{target_category_id:categoryMoveTarget.value}:{}})
    deleteCategoryDialog.value=false
    ElMessage.success(`分类已删除，已转移 ${data.moved_count} 条素材`)
    if(data.disabled_key_count)ElMessage.warning(`有 ${data.disabled_key_count} 个仅授权原分类的 API 密钥已停用，请在系统设置中重新配置权限`)
    if(uploadForm.category_id===source.id)uploadForm.category_id=categoryMoveTarget.value
    if(batchTarget.value===source.id)batchTarget.value=undefined
    randomForm.category_ids=randomForm.category_ids.filter(id=>id!==source.id)
    await loadCategories(); await loadAssets()
  } catch(e:any){ ElMessage.error(e.response?.data?.detail||'删除失败，请刷新分类后重试') }
  finally {categoryDeleteBusy.value=false}
}
function editProvider(p?:any){ Object.assign(providerForm,p?{id:p.id,name:p.name,base_url:p.base_url,api_key:'',models:[...(p.models||[])],template_role:p.template_role||'user',enabled:p.enabled}:{id:0,name:'',base_url:'http://host.docker.internal:1234/v1',api_key:'',models:[],template_role:'user',enabled:true}); dialogs.provider=true }
async function saveProvider(){ if(!providerForm.name||!providerForm.base_url)return ElMessage.warning('请填写服务名称和 Base URL'); const body:any={name:providerForm.name,base_url:providerForm.base_url,api_key:providerForm.api_key,models:providerForm.models,template_role:providerForm.template_role,enabled:providerForm.enabled}; if(providerForm.id&&!providerForm.api_key)delete body.api_key; if(providerForm.id) await api.patch(`/api/v1/providers/${providerForm.id}`,body); else await api.post('/api/v1/providers',body); dialogs.provider=false; await loadProviders(); ElMessage.success('服务已保存') }
async function pullProviderModels(p:any){ try{const {data}=await api.post(`/api/v1/providers/${p.id}/models/pull`);await loadProviders();ElMessage.success(`已拉取 ${data.count} 个模型`)}catch(e:any){ElMessage.error(e.response?.data?.detail||'拉取模型失败')} }
async function testProvider(p:any){ const {data}=await api.post(`/api/v1/providers/${p.id}/test`); data.ok?ElMessage.success(data.message):ElMessage.error(data.message) }
async function deleteProvider(p:any){ try{await ElMessageBox.confirm('删除后已有素材仍会保留，但无法使用该服务重新分析。确定吗？','确认删除',{type:'warning'});await api.delete(`/api/v1/providers/${p.id}`);await loadProviders()}catch(e:any){if(e!== 'cancel')ElMessage.error(e.response?.data?.detail||'删除失败')} }
async function editProfile(p?:any){ Object.assign(profileForm,p?{...p}:{id:0,name:'',system_prompt:'',temperature:.2,max_tokens:1200,enabled:true}); dialogs.profile=true }
async function saveProfile(){ if(profileForm.id) await api.patch(`/api/v1/prompt-profiles/${profileForm.id}`,profileForm); else await api.post('/api/v1/prompt-profiles',profileForm); dialogs.profile=false; await loadProfiles(); ElMessage.success('模板已保存') }
async function randomize(){ if(!randomForm.category_ids.length)return ElMessage.warning('至少选择一个分类'); randomItems.value=(await api.post('/api/v1/random',randomForm)).data.items }
async function copyText(text:string){ await navigator.clipboard.writeText(text); ElMessage.success('已复制到剪贴板') }
async function downloadFile(url:string, fallbackName:string){ const response=await api.get(url,{responseType:'blob'}); const blobUrl=URL.createObjectURL(response.data); const link=document.createElement('a'); link.href=blobUrl; link.download=fallbackName; link.click(); URL.revokeObjectURL(blobUrl) }
function downloadBackup(){ downloadFile('/api/v1/backup','visual-prompt-library-backup.zip') }
function exportCategory(id:number){ downloadFile(`/api/v1/export?category_id=${id}`,`category-${id}.json`) }
onMounted(()=>{document.addEventListener('paste',pasteImage); window.addEventListener('vpl-auth-expired',handleAuthExpired); if(loggedIn.value)bootstrap()}); onUnmounted(()=>{document.removeEventListener('paste',pasteImage); window.removeEventListener('vpl-auth-expired',handleAuthExpired); if(jobTimer.value)window.clearInterval(jobTimer.value); if(avatarPreviewUrl.value)URL.revokeObjectURL(avatarPreviewUrl.value); clearGeneratedImage()})
</script>

<template>
  <div v-if="!loggedIn" class="login-page"><div class="login-card"><div class="brand-mark">✦</div><h1>AI Prompt Library</h1><p>视觉反推提示词素材库</p><el-form @submit.prevent="login"><el-form-item><el-input v-model="loginForm.username" size="large" placeholder="管理员账号" /></el-form-item><el-form-item><el-input v-model="loginForm.password" size="large" type="password" show-password placeholder="管理员密码" /></el-form-item><el-button class="login-btn" :loading="loading" type="primary" size="large" @click="login">进入素材库</el-button></el-form><small>首次使用请在 .env 中修改 ADMIN_PASSWORD</small></div></div>
  <div v-else class="shell">
    <aside class="sidebar"><div class="logo"><span>✦</span><div><b>AI Prompt</b><small>LIBRARY</small></div></div><nav><button v-for="item in visibleNav" :key="item.id" :class="{active:page===item.id}" @click="page=item.id as Page"><component :is="item.icon"/><span>{{item.label}}</span></button></nav><div class="sidebar-bottom"><div class="status-dot"><i/>系统运行正常</div><button class="logout" @click="logout">退出登录</button></div></aside>
    <main class="main"><header class="topbar"><div><span class="eyebrow">工作台 / {{currentLabel}}</span><h2>{{currentLabel}}</h2></div><div class="top-actions"><el-button class="top-refresh" circle @click="bootstrap" title="刷新数据"><el-icon><RefreshRight/></el-icon></el-button><el-dropdown trigger="click" @command="handleUserMenu"><div class="profile-chip"><div class="user-avatar"><img v-if="currentUser.avatar_url" :src="imageUrl(currentUser.avatar_url)"/><span v-else>{{(currentUser.username||'A').slice(0,1).toUpperCase()}}</span></div><div class="profile-copy"><b>{{currentUser.username}}</b><small>{{currentUser.role==='admin'?'管理员':'普通账号'}}</small></div><ArrowDown class="profile-arrow"/></div><template #dropdown><el-dropdown-menu><el-dropdown-item v-if="currentUser.role==='admin'" command="users"><User/> 账号管理</el-dropdown-item><el-dropdown-item v-if="currentUser.role==='admin'" command="settings"><Setting/> 系统设置</el-dropdown-item><el-dropdown-item divided command="logout">退出登录</el-dropdown-item></el-dropdown-menu></template></el-dropdown></div></header>
      <section ref="contentRef" class="content" @scroll="handleContentScroll">
        <template v-if="page==='dashboard'"><div class="hero"><div><span class="eyebrow light">WELCOME BACK</span><h1>让每一张图，<em>都变成灵感。</em></h1><p>集中管理视觉素材与 AI 反推提示词，让创作从这里开始。</p><el-button type="primary" @click="page='assets'">浏览素材库 <el-icon><Picture/></el-icon></el-button></div><div class="hero-orb">✦</div></div><div class="stat-grid"><div class="stat-card"><span>素材总数</span><strong>{{total}}</strong><i><Picture/></i></div><div class="stat-card"><span>启用分类</span><strong>{{categories.filter(c=>c.enabled).length}}</strong><i><Collection/></i></div><div class="stat-card"><span>AI 服务</span><strong>{{providers.filter(p=>p.enabled).length}}</strong><i><Connection/></i></div><div class="stat-card"><span>分析模板</span><strong>{{profiles.length}}</strong><i><Files/></i></div></div><div v-if="currentUser.role==='admin'" class="progress-card"><div class="progress-heading"><div><span class="eyebrow">BACKGROUND WORKER</span><h3>分析任务进度</h3><p>{{jobProgress.active ? `还有 ${jobProgress.active} 个任务正在处理` : '当前没有排队中的任务'}}</p></div><strong>{{jobProgress.percentage}}%</strong></div><div v-if="jobProgress.current" class="current-job"><img :src="imageUrl(jobProgress.current.thumbnail_url)"/><div class="current-job-copy"><span class="eyebrow">当前分析素材</span><b>{{jobProgress.current.original_filename || `素材 #${jobProgress.current.asset_id}`}}</b><small>{{jobProgress.current.category_name}} · {{jobProgress.current.status==='processing'?'运行中':'排队中'}}</small></div><el-tag type="warning" effect="dark">{{jobProgress.current.status==='processing'?'运行中':'排队中'}}</el-tag></div><el-progress :percentage="jobProgress.percentage" :stroke-width="10" :status="jobProgress.failed && !jobProgress.active ? 'exception' : undefined"/><div class="progress-counts"><span><i class="dot completed"/>已完成 {{jobProgress.completed}}</span><span><i class="dot active"/>进行中 {{jobProgress.active}}</span><span><i class="dot failed"/>失败 {{jobProgress.failed}}</span></div></div><div v-if="currentUser.role=== 'admin' && failedJobs.length" class="failed-jobs"><div class="failed-jobs-heading"><div><h3>失败图片</h3><p>可直接定位并重新分析，不会影响后续任务。</p></div><el-button text type="primary" @click="page='jobs'">查看任务列表 →</el-button></div><div class="failed-job-list"><div v-for="job in failedJobs" :key="job.id" class="failed-job"><img :src="imageUrl(job.thumbnail_url)"/><div class="failed-job-copy"><b>{{job.original_filename || `素材 #${job.asset_id}`}}</b><small>{{job.category_name}} · {{job.error_message || '分析失败'}}</small></div><el-button type="warning" plain size="small" @click="reanalyzeJob(job)">重新分析</el-button></div></div></div><div class="section-head"><div><h3>最近素材</h3><p>最新加入的视觉灵感</p></div><el-button text type="primary" @click="page='assets'">查看全部 →</el-button></div><div class="asset-grid compact"><div v-for="a in assets.slice(0,6)" :key="a.id" class="asset-card" @click="openAsset(a)"><img v-if="a.thumbnail_url" :src="imageUrl(a.thumbnail_url)"/><div v-else class="asset-placeholder"><Picture/><span>纯提示词</span></div><div class="asset-meta"><b>#{{a.id}}</b><span>{{a.category_name}}</span></div></div><div v-if="!assets.length" class="empty">还没有素材，去保存第一个灵感吧</div></div></template>
        <template v-else-if="page==='assets'">
          <div class="page-toolbar">
            <div><h3>素材库</h3><p>管理图片、提示词和 AI 反推结果</p></div>
            <div class="toolbar-actions">
              <el-button :disabled="batchBusy" @click="toggleBatchMode">{{batchMode?'退出批量':'批量选择'}}</el-button>
              <el-input :disabled="batchBusy" v-model="filters.search" clearable placeholder="搜索文件名或提示词" @keyup.enter="loadAssets"><template #prefix><Search/></template></el-input>
              <el-select :disabled="batchBusy" v-model="filters.category_id" clearable placeholder="全部分类" @change="changeAssetCategory"><el-option v-for="c in categories" :key="c.id" :label="c.name" :value="c.id"/></el-select>
              <el-button type="primary" @click="uploadRef?.click()"><Upload/> 上传素材</el-button>
              <el-button @click="openManualPrompt"><Plus/> 上传提示词</el-button>
              <el-button @click="archiveTransfer?.openImport()"><Upload/> 导入 ZIP</el-button>
              <el-button @click="archiveTransfer?.openExport()"><Download/> 导出 ZIP</el-button>
              <el-button @click="folderRef?.click()"><FolderOpened/> 文件夹</el-button>
              <span class="paste-tip">支持 Ctrl + V 粘贴图片</span>
              <input ref="uploadRef" hidden type="file" multiple accept=".jpg,.jpeg,.png,.webp" @change="chooseFiles"/>
              <input ref="folderRef" hidden type="file" multiple webkitdirectory directory accept=".jpg,.jpeg,.png,.webp" @change="chooseFiles"/>
            </div>
          </div>
          <div v-if="uploadFiles.length" class="upload-strip">
            <b>待上传 {{uploadFiles.length}} 张</b>
            <el-radio-group v-model="uploadForm.mode" class="upload-mode">
              <el-radio-button label="analyze">AI 反推</el-radio-button>
              <el-radio-button v-if="uploadFiles.length===1" label="manual">已有提示词</el-radio-button>
              <el-radio-button label="image_only">仅保存图片</el-radio-button>
            </el-radio-group>
            <el-select v-model="uploadForm.category_id" placeholder="素材分类"><el-option v-for="c in categories" :key="c.id" :label="c.name" :value="c.id"/></el-select>
            <template v-if="uploadForm.mode==='analyze'">
              <el-select v-model="uploadForm.provider_id" clearable placeholder="AI 服务" @change="chooseUploadProvider"><el-option v-for="p in providers.filter(item=>item.enabled)" :key="p.id" :label="p.name" :value="p.id"/></el-select>
              <el-select v-if="uploadForm.provider_id" v-model="uploadForm.model_name" filterable placeholder="本次使用的模型"><el-option v-for="model in availableUploadModels" :key="model" :label="model" :value="model"/></el-select>
              <el-select v-model="uploadForm.prompt_profile_id" clearable placeholder="视觉分析模板"><el-option v-for="p in profiles.filter(item=>item.enabled)" :key="p.id" :label="p.name" :value="p.id"/></el-select>
            </template>
            <el-input v-if="uploadForm.mode==='manual'" v-model="uploadForm.prompt_text" class="upload-prompt" type="textarea" :rows="3" placeholder="输入这张图片已有的提示词，不会触发 AI 反推"/>
            <span v-if="uploadFiles.length>1" class="upload-hint">批量上传不填写提示词</span>
            <el-button type="primary" :loading="submitting" @click="upload()">{{uploadForm.mode==='analyze'?'开始上传并分析':uploadForm.mode==='manual'?'保存素材':'保存图片'}}</el-button>
            <el-button @click="uploadFiles=[]">清空</el-button>
          </div>
          <div v-if="batchMode" class="batch-toolbar">
            <el-checkbox :model-value="allLoadedSelected" :indeterminate="batchIds.length>0&&!allLoadedSelected" :disabled="batchBusy||assetsLoading" @change="toggleLoadedAssets">全选已加载</el-checkbox>
            <b>已选 {{batchIds.length}} 条</b><small>仅操作勾选素材，每次最多 500 条</small>
            <el-button :disabled="batchBusy||!batchIds.length" @click="batchIds=[]">清空选择</el-button>
            <el-select v-model="batchTarget" :disabled="batchBusy" placeholder="移动到分类" aria-label="批量移动目标分类"><el-option v-for="c in categories" :key="c.id" :label="c.name" :value="c.id"/></el-select>
            <el-button :disabled="batchBusy||assetsLoading||!batchIds.length||!batchTarget" @click="runBatch('move')">移动所选</el-button>
            <el-button type="danger" :disabled="batchBusy||assetsLoading||!batchIds.length" @click="runBatch('delete')">删除所选</el-button>
          </div>
          <div class="asset-grid">
            <div v-for="a in assets" :key="a.id" class="asset-card" :class="{'batch-selected':batchMode&&batchIds.includes(a.id)}" @click="batchMode?toggleBatchAsset(a.id):openAsset(a)">
              <div v-if="batchMode" class="asset-selection" @click.stop><el-checkbox :model-value="batchIds.includes(a.id)" :disabled="batchBusy" :aria-label="`选择素材 #${a.id}`" @change="toggleBatchAsset(a.id)">选择</el-checkbox></div>
              <div class="thumb-wrap"><img v-if="a.thumbnail_url" :src="imageUrl(a.thumbnail_url)"/><div v-else class="asset-placeholder"><Picture/><span>纯提示词</span></div><span :class="['status',a.status]">{{statusLabel(a.status)}}</span></div>
              <div class="asset-meta"><b>#{{a.id}}</b><span>{{a.category_name}}</span><small>{{assetLabel(a)}}</small></div>
            </div>
            <div v-if="!assets.length" class="empty">暂无素材。可以上传图片或直接保存提示词。</div>
          </div>
          <div class="asset-load-more"><span v-if="assetsLoading">正在加载更多素材…</span><span v-else-if="assetsHasMore">下拉继续加载</span><span v-else>已显示全部 {{total}} 条素材</span></div>
        </template>
        <template v-else-if="page==='random'"><div class="page-toolbar"><div><h3>随机提示词</h3><p>从多个分类的候选池中，随机抽取完整提示词，不做拼接。</p></div></div><div class="random-panel"><div class="form-label">候选分类</div><el-select v-model="randomForm.category_ids" multiple collapse-tags placeholder="选择一个或多个分类"><el-option v-for="c in categories" :key="c.id" :label="c.name" :value="c.id"/></el-select><div class="random-row"><label>抽取数量 <el-input-number v-model="randomForm.count" :min="1" :max="100"/></label><label>Seed <el-input-number v-model="randomForm.seed" :min="0" :max="999999999"/></label><el-button type="primary" size="large" @click="randomize"><MagicStick/> 开始抽取</el-button></div></div><div class="result-list"><div v-for="item in randomItems" :key="item.asset_id" class="result-card"><img v-if="item.thumbnail_url" :src="imageUrl(item.thumbnail_url)"/><div v-else class="result-placeholder"><Picture/></div><div><span class="eyebrow">#{{item.asset_id}} · {{item.category_name}}</span><p>{{item.prompt}}</p></div><el-button circle @click="copyText(item.prompt)"><CopyDocument/></el-button></div><div v-if="!randomItems.length" class="empty">选择分类并开始抽取，结果会显示在这里</div></div></template>
        <template v-else-if="page==='categories'"><div class="page-toolbar"><div><h3>分类管理</h3><p>分类由你定义，图片文件不会因改名而移动。</p></div><el-button type="primary" @click="editCategory()"><Plus/> 新增分类</el-button></div><div class="table-card"><el-table :data="categories" stripe><el-table-column prop="name" label="分类名称"/><el-table-column prop="description" label="描述"/><el-table-column prop="asset_count" label="素材数" width="100"/><el-table-column prop="sort_order" label="排序" width="80"/><el-table-column label="状态" width="100"><template #default="s"><el-tag :type="s.row.enabled?'success':'info'">{{s.row.enabled?'启用':'停用'}}</el-tag></template></el-table-column><el-table-column label="操作" width="210" fixed="right"><template #default="s"><el-button v-if="currentUser.role==='admin'" link type="primary" @click="editCategory(s.row)">编辑</el-button><el-button v-if="currentUser.role==='admin'" link type="danger" @click="deleteCategory(s.row)">{{s.row.asset_count?'转移并删除':'删除'}}</el-button></template></el-table-column></el-table></div></template>
        <template v-else-if="page==='providers'"><div class="page-toolbar"><div><h3>AI 服务管理</h3><p>每个服务可拉取或手动添加多个模型，上传素材时再选择本次使用的模型。</p></div><el-button type="primary" @click="editProvider()"><Plus/> 新增服务</el-button></div><div class="provider-grid"><div v-for="p in providers" :key="p.id" class="provider-card"><div class="provider-icon"><Connection/></div><div class="provider-info"><h4>{{p.name}} <el-tag size="small" :type="p.enabled?'success':'info'">{{p.enabled?'已启用':'已停用'}}</el-tag></h4><p>{{p.base_url}}</p><div class="provider-models"><el-tag v-for="model in p.models" :key="model" size="small" effect="plain">{{model}}</el-tag><span v-if="!p.models.length" class="muted">尚未添加模型</span></div><small>{{p.models.length}} 个模型 · {{p.api_key_masked||'未设置 Key'}}</small></div><div class="card-actions"><el-button link type="primary" @click="pullProviderModels(p)"><Refresh/> 拉取模型</el-button><el-button link @click="testProvider(p)">测试连接</el-button><el-button link @click="editProvider(p)">编辑</el-button><el-button link type="danger" @click="deleteProvider(p)">删除</el-button></div></div><div v-if="!providers.length" class="empty">尚未配置 AI 服务</div></div></template>
        <template v-else-if="page==='profiles'"><div class="page-toolbar"><div><h3>系统提示词模板</h3><p>后台可编辑的视觉分析专家指令，决定 AI 的输出风格。</p></div><el-button type="primary" @click="editProfile()"><Plus/> 新增模板</el-button></div><div class="profile-list"><div v-for="p in profiles" :key="p.id" class="profile-card"><div><h4>{{p.name}} <el-tag size="small">{{p.enabled?'启用':'停用'}}</el-tag></h4><p>{{p.system_prompt.slice(0,180)}}{{p.system_prompt.length>180?'…':''}}</p><small>temperature {{p.temperature}} · max tokens {{p.max_tokens}}</small></div><el-button @click="editProfile(p)">编辑模板</el-button></div></div></template>
        <template v-else-if="page==='jobs'"><div class="page-toolbar"><div><h3>分析任务</h3><p>上传请求立即返回，视觉分析在后台队列中执行。</p></div><el-button @click="loadJobs"><Refresh/> 刷新</el-button></div><div class="table-card"><el-table :data="jobs" stripe><el-table-column prop="id" label="任务" width="80"/><el-table-column prop="asset_id" label="素材 ID" width="100"/><el-table-column prop="status" label="状态"/><el-table-column prop="error_message" label="错误信息"/><el-table-column label="操作" width="120"><template #default="s"><el-button v-if="s.row.status==='failed'" link type="warning" @click="reanalyzeJob(s.row)">重新分析</el-button></template></el-table-column><el-table-column prop="created_at" label="创建时间"/></el-table></div></template>
        <template v-else-if="page==='users'"><div class="page-toolbar"><div><h3>账号管理</h3><p>新增账号并控制每个账号可以看到的素材分类。</p></div><el-button type="primary" @click="editUser()"><Plus/> 新增账号</el-button></div><div class="table-card"><el-table :data="users" stripe><el-table-column label="账号" min-width="180"><template #default="s"><div class="user-cell"><div class="mini-avatar"><img v-if="s.row.avatar_url" :src="imageUrl(s.row.avatar_url)"/><span v-else>{{s.row.username.slice(0,1).toUpperCase()}}</span></div><b>{{s.row.username}}</b></div></template></el-table-column><el-table-column label="角色" width="110"><template #default="s"><el-tag :type="s.row.role==='admin'?'warning':'info'">{{s.row.role==='admin'?'管理员':'普通账号'}}</el-tag></template></el-table-column><el-table-column label="可见分类" min-width="260"><template #default="s"><span v-if="s.row.role==='admin'" class="muted">全部分类</span><el-tag v-for="name in s.row.category_names" v-else :key="name" size="small" class="category-tag">{{name}}</el-tag><span v-if="s.row.role!=='admin'&&!s.row.category_names.length" class="muted">未分配</span></template></el-table-column><el-table-column label="状态" width="100"><template #default="s"><el-tag :type="s.row.enabled?'success':'info'">{{s.row.enabled?'启用':'停用'}}</el-tag></template></el-table-column><el-table-column label="操作" width="150"><template #default="s"><el-button link type="primary" @click="editUser(s.row)"><Edit/> 编辑</el-button><el-button link type="danger" @click="deleteUser(s.row)"><Delete/></el-button></template></el-table-column></el-table></div></template>
        <template v-else-if="page==='settings'"><div class="page-toolbar"><div><h3>系统设置</h3><p>管理多个 ComfyUI 访问密钥，并限制每个密钥可访问的素材分类。</p></div><el-button type="primary" @click="editComfyKey()"><Plus/> 新增密钥</el-button></div><div class="settings-card legacy-key"><div class="settings-icon"><Key/></div><div class="settings-copy"><h3>默认兼容密钥</h3><p>当前密钥：<code>{{settingsForm.masked||'未设置'}}</code></p><small>兼容旧版部署，默认可访问全部分类。新工作流建议使用下方独立密钥。</small></div><el-input v-model="settingsForm.comfyui_api_key" type="password" show-password placeholder="输入新的默认密钥"/><el-button type="primary" @click="saveSettings">更新默认密钥</el-button></div><div class="table-card comfy-key-table"><el-table :data="comfyKeys" stripe><el-table-column prop="name" label="密钥名称" min-width="180"/><el-table-column prop="key_masked" label="密钥" min-width="180"><template #default="s"><code>{{s.row.key_masked}}</code></template></el-table-column><el-table-column label="可访问分类" min-width="260"><template #default="s"><el-tag v-if="s.row.all_categories" type="success">全部分类</el-tag><template v-else><el-tag v-for="name in s.row.category_names" :key="name" size="small" class="category-tag">{{name}}</el-tag></template></template></el-table-column><el-table-column label="状态" width="100"><template #default="s"><el-tag :type="s.row.enabled?'success':'info'">{{s.row.enabled?'启用':'停用'}}</el-tag></template></el-table-column><el-table-column label="操作" width="150"><template #default="s"><el-button link type="primary" @click="editComfyKey(s.row)"><Edit/> 编辑</el-button><el-button v-if="s.row.name!=='默认 ComfyUI 密钥'" link type="danger" @click="deleteComfyKey(s.row)"><Delete/></el-button></template></el-table-column></el-table></div></template>
        <template v-else><div class="page-toolbar"><div><h3>导入导出</h3><p>按分类导入导出图片与 TXT 的 ZIP，或下载完整数据备份。</p></div><div class="toolbar-actions"><el-button @click="archiveTransfer?.openImport()">导入 ZIP</el-button><el-button type="primary" @click="archiveTransfer?.openExport()">导出分类 ZIP</el-button></div></div><div class="backup-card"><Download/><div><h4>完整数据备份</h4><p>包含 SQLite 数据库、原图与缩略图的 ZIP 文件。</p></div><el-button type="primary" @click="downloadBackup">下载备份</el-button></div><div class="backup-card" v-for="c in categories" :key="c.id"><Files/><div><h4>导出「{{c.name}}」</h4><p>导出该分类的素材 ID、分类名、完整提示词与图片路径。</p></div><el-button @click="exportCategory(c.id)">下载 JSON</el-button></div></template>
      </section>
    </main>
    <ArchiveTransfer ref="archiveTransfer" :categories="categories" :default-category="filters.category_id" @completed="archiveCompleted"/>
    <el-drawer v-model="drawer" title="素材详情" size="520px">
      <div v-if="selected" class="detail">
        <img v-if="selected.image_url" class="detail-image" :src="imageUrl(selected.image_url)"/>
        <div v-else class="detail-placeholder"><Picture/><span>纯提示词 · 尚未添加图片</span><el-button size="small" @click="detailImageRef?.click()">添加图片</el-button><input ref="detailImageRef" hidden type="file" accept=".jpg,.jpeg,.png,.webp" @change="chooseDetailImage"/></div>
        <div class="detail-tags"><el-tag>#{{selected.id}}</el-tag><el-tag type="info">{{selected.category_name}}</el-tag><el-tag :type="selected.status==='completed'||selected.status==='saved'?'success':selected.status==='failed'?'danger':'warning'">{{statusLabel(selected.status)}}</el-tag></div>
        <div class="detail-info"><span>原始文件名 <b>{{selected.original_filename||'尚未添加图片'}}</b></span><span>尺寸 <b>{{selected.image_url?`${selected.width} × ${selected.height}`:'—'}}</b></span><span>模型 <b>{{selected.model_name||'未使用 AI 模型'}}</b></span><span>分析模板 <b>{{profiles.find(p=>p.id===selected.prompt_profile_id)?.name||'未使用分析模板'}}</b></span></div>
        <h4>移动分类</h4><el-select v-model="selected.category_id" style="width:100%"><el-option v-for="c in categories" :key="c.id" :label="c.name" :value="c.id"/></el-select>
        <h4>AI 原始分析</h4><div class="readonly-text">{{selected.ai_original_text || (selected.status==='pending'||selected.status==='processing'?'等待后台分析结果…':'暂无 AI 原始分析')}}</div>
        <h4>当前提示词 <el-button link type="primary" :disabled="!selected.ai_original_text" @click="restore">恢复 AI 原文</el-button></h4>
        <el-input v-model="selected.prompt_text" type="textarea" :rows="10"/>
        <div class="drawer-actions"><el-button @click="copyText(selected.prompt_text)"><CopyDocument/>复制</el-button><el-button type="primary" @click="saveAsset">保存修改</el-button><el-button :disabled="!selected.image_url||selected.status==='pending'||selected.status==='processing'" @click="openReanalyze(selected)">重新分析</el-button><el-button :disabled="!selected.prompt_text?.trim()||selected.status==='pending'||selected.status==='processing'" @click="openGenerateImage(selected)"><MagicStick/>生成图片</el-button><el-button type="danger" plain @click="deleteAsset()">删除</el-button></div>
      </div>
    </el-drawer>
    <el-dialog v-model="deleteCategoryDialog" title="删除分类" width="500px" :close-on-click-modal="false" :close-on-press-escape="!categoryDeleteBusy" :show-close="!categoryDeleteBusy">
      <template v-if="deletingCategory">
        <p>将删除分类“{{deletingCategory.name}}”（当前 {{deletingCategory.asset_count}} 条素材）。</p>
        <p>素材会完整转移到目标分类，图片、提示词和分析任务均保留；此操作不删除素材文件。</p>
        <el-select v-model="categoryMoveTarget" :disabled="categoryDeleteBusy" clearable placeholder="选择接收素材的分类" aria-label="接收素材的分类" style="width:100%"><el-option v-for="c in categoryMoveOptions" :key="c.id" :label="c.name" :value="c.id"/></el-select>
        <p v-if="!categoryMoveOptions.length&&deletingCategory.asset_count">没有其他分类，请先新建一个分类。</p>
        <p v-if="!deletingCategory.asset_count">空分类可直接删除，无需选择目标分类。</p>
        <p class="form-help">原分类授权将移除，不会自动授予目标分类权限。仅授权原分类的 API 密钥会停用，避免意外扩大访问范围。删除分类不可撤销。</p>
      </template>
      <template #footer><el-button :disabled="categoryDeleteBusy" @click="deleteCategoryDialog=false">取消</el-button><el-button type="danger" :loading="categoryDeleteBusy" :disabled="!!deletingCategory?.asset_count&&!categoryMoveTarget" @click="confirmDeleteCategory">{{deletingCategory?.asset_count?'确认转移并删除':'确认删除'}}</el-button></template>
    </el-dialog>
    <el-dialog v-model="dialogs.category" :title="categoryForm.id?'编辑分类':'新增分类'" width="440px"><el-form label-position="top"><el-form-item label="名称"><el-input v-model="categoryForm.name"/></el-form-item><el-form-item label="描述"><el-input v-model="categoryForm.description"/></el-form-item><el-form-item label="排序"><el-input-number v-model="categoryForm.sort_order"/></el-form-item><el-form-item label="启用"><el-switch v-model="categoryForm.enabled"/></el-form-item></el-form><template #footer><el-button @click="dialogs.category=false">取消</el-button><el-button type="primary" @click="saveCategory">保存</el-button></template></el-dialog>
    <el-dialog v-model="dialogs.manualPrompt" title="上传提示词" width="560px">
      <el-form label-position="top">
        <el-form-item label="素材分类"><el-select v-model="manualPromptForm.category_id" placeholder="请选择分类" style="width:100%"><el-option v-for="c in categories" :key="c.id" :label="c.name" :value="c.id"/></el-select></el-form-item>
        <el-form-item label="提示词"><el-input v-model="manualPromptForm.prompt_text" type="textarea" :rows="8" placeholder="输入或粘贴完整提示词"/></el-form-item>
        <el-form-item label="图片（可选）"><div class="optional-image"><el-button @click="manualPromptImageRef?.click()">选择图片</el-button><span>{{manualPromptImage?.name || '暂不选择，以后可以补充'}}</span><el-button v-if="manualPromptImage" link type="danger" @click="manualPromptImage=null">移除</el-button><input ref="manualPromptImageRef" hidden type="file" accept=".jpg,.jpeg,.png,.webp" @change="chooseManualPromptImage"/></div></el-form-item>
        <small class="form-help">直接保存，不会调用 AI 反推。</small>
      </el-form>
      <template #footer><el-button @click="dialogs.manualPrompt=false">取消</el-button><el-button type="primary" :loading="submitting" @click="saveManualPrompt()">保存提示词</el-button></template>
    </el-dialog>
    <el-dialog v-model="dialogs.reanalyze" title="重新分析" width="520px">
      <p class="reanalyze-help">选择本次使用的服务、模型和模板。分析完成前会保留原提示词，失败也不会清空。</p>
      <el-form label-position="top">
        <el-form-item label="AI 服务"><el-select v-model="reanalyzeForm.provider_id" placeholder="选择 AI 服务" style="width:100%" @change="chooseReanalyzeProvider"><el-option v-for="p in providers.filter(item=>item.enabled)" :key="p.id" :label="p.name" :value="p.id"/></el-select></el-form-item>
        <el-form-item label="模型"><el-select v-model="reanalyzeForm.model_name" filterable placeholder="选择模型" style="width:100%"><el-option v-for="model in availableReanalyzeModels" :key="model" :label="model" :value="model"/></el-select></el-form-item>
        <el-form-item label="视觉分析模板"><el-select v-model="reanalyzeForm.prompt_profile_id" placeholder="选择模板" style="width:100%"><el-option v-for="p in profiles.filter(item=>item.enabled)" :key="p.id" :label="p.name" :value="p.id"/></el-select></el-form-item>
      </el-form>
      <template #footer><el-button @click="dialogs.reanalyze=false">取消</el-button><el-button type="primary" :loading="submitting" @click="submitReanalyze">开始分析</el-button></template>
    </el-dialog>
    <el-dialog v-model="dialogs.generateImage" class="generate-image-dialog" title="使用提示词生成图片" width="600px" :show-close="!generating&&!savingGenerated" :close-on-click-modal="!generating&&!savingGenerated" :close-on-press-escape="!generating&&!savingGenerated">
      <p class="reanalyze-help">使用当前已保存的提示词生成图片。请在 AI 服务管理中配置支持 OpenAI 兼容生图接口的服务和模型。</p>
      <el-form label-position="top">
        <el-form-item label="生图服务"><el-select v-model="generateForm.provider_id" :disabled="generating||savingGenerated" placeholder="选择生图服务" style="width:100%" @change="chooseGenerateProvider"><el-option v-for="p in providers.filter(item=>item.enabled)" :key="p.id" :label="p.name" :value="p.id"/></el-select></el-form-item>
        <el-form-item label="生图模型"><el-select v-model="generateForm.model_name" :disabled="generating||savingGenerated" filterable placeholder="选择已配置的生图模型" style="width:100%"><el-option v-for="model in availableGenerateModels" :key="model" :label="model" :value="model"/></el-select></el-form-item>
        <el-form-item label="本次提示词"><div class="generate-prompt">{{generateTarget?.prompt_text}}</div></el-form-item>
      </el-form>
      <div v-if="generatedUrl" class="generated-preview"><div class="generated-heading"><b>生成结果</b><span>{{generatedModel}}</span></div><img :src="generatedUrl" alt="生成的图片预览"/><small>选择保存后才会写入素材库，不会覆盖原图；下载为原始图片，存入素材库会按现有规则压缩。</small></div>
      <template #footer><div class="generate-actions"><el-button :disabled="generating||savingGenerated" @click="dialogs.generateImage=false">关闭</el-button><el-button v-if="generatedUrl" :disabled="generating||savingGenerated" @click="downloadGenerated">下载图片</el-button><el-button v-if="generatedUrl&&!generateTarget?.image_url" :disabled="generating" :loading="savingGenerated" @click="saveGeneratedImage('attach')">补充到当前素材</el-button><el-button v-if="generatedUrl" :disabled="generating" :loading="savingGenerated" @click="saveGeneratedImage('new')">另存为新素材</el-button><el-button type="primary" :loading="generating" :disabled="savingGenerated" @click="submitGenerateImage">{{generatedUrl?'重新生成':'生成图片'}}</el-button></div></template>
    </el-dialog>
    <el-dialog v-model="dialogs.provider" :title="providerForm.id?'编辑 AI 服务':'新增 AI 服务'" width="560px"><el-form label-position="top"><el-form-item label="名称"><el-input v-model="providerForm.name"/></el-form-item><el-form-item label="Base URL"><el-input v-model="providerForm.base_url" placeholder="http://host.docker.internal:1234/v1"/></el-form-item><el-form-item label="API Key"><el-input v-model="providerForm.api_key" type="password" show-password placeholder="留空则保持原 Key"/></el-form-item><el-form-item label="模型列表"><el-select v-model="providerForm.models" multiple filterable allow-create default-first-option style="width:100%" placeholder="可手动输入模型名称"><el-option v-for="model in providerForm.models" :key="model" :label="model" :value="model"/></el-select><small class="form-help">保存后可在服务卡片点击“拉取模型”，自动从 /models 获取并更新列表。</small></el-form-item><el-form-item label="视觉分析模板传递模式"><el-select v-model="providerForm.template_role"><el-option label="兼容（默认）：模板与图片放入 User 消息" value="user"/><el-option label="System：适用于支持系统指令的渠道" value="system"/></el-select><small class="form-help">默认使用兼容模式；支持系统指令的渠道也可选择 System。保存后需重新分析素材；不影响生图接口。</small></el-form-item><el-form-item label="启用"><el-switch v-model="providerForm.enabled"/></el-form-item></el-form><template #footer><el-button @click="dialogs.provider=false">取消</el-button><el-button type="primary" @click="saveProvider">保存</el-button></template></el-dialog>
    <el-dialog v-model="dialogs.profile" :title="profileForm.id?'编辑提示词模板':'新增提示词模板'" width="700px"><el-form label-position="top"><el-form-item label="名称"><el-input v-model="profileForm.name"/></el-form-item><el-form-item label="System Prompt"><el-input v-model="profileForm.system_prompt" type="textarea" :rows="14"/></el-form-item><div class="inline-fields"><el-form-item label="Temperature"><el-input-number v-model="profileForm.temperature" :min="0" :max="2" :step=".1"/></el-form-item><el-form-item label="Max Tokens"><el-input-number v-model="profileForm.max_tokens" :min="100" :max="8000"/></el-form-item><el-form-item label="启用"><el-switch v-model="profileForm.enabled"/></el-form-item></div></el-form><template #footer><el-button @click="dialogs.profile=false">取消</el-button><el-button type="primary" @click="saveProfile">保存</el-button></template></el-dialog>
    <el-dialog v-model="dialogs.user" :title="userForm.id?'编辑账号':'新增账号'" width="560px"><el-form label-position="top"><el-form-item label="头像"><div class="avatar-editor"><div class="avatar-preview"><img v-if="avatarFile" :src="avatarPreviewUrl"/><img v-else-if="userForm.avatar_url" :src="imageUrl(userForm.avatar_url)"/><span v-else>{{(userForm.username||'A').slice(0,1).toUpperCase()}}</span></div><div><el-button @click="avatarRef?.click()"><Upload/> 上传头像</el-button><small>支持 JPG、PNG、WEBP，自动裁剪为 256px。</small></div><input ref="avatarRef" hidden type="file" accept=".jpg,.jpeg,.png,.webp" @change="chooseAvatar"/></div></el-form-item><el-form-item label="账号名"><el-input v-model="userForm.username" :disabled="!!userForm.id" placeholder="例如：designer"/></el-form-item><el-form-item :label="userForm.id?'重置密码（留空不修改）':'初始密码'"><el-input v-model="userForm.password" type="password" show-password placeholder="至少 6 位"/></el-form-item><div class="inline-fields"><el-form-item label="角色"><el-select v-model="userForm.role"><el-option label="普通账号" value="user"/><el-option label="管理员" value="admin"/></el-select></el-form-item><el-form-item label="状态"><el-switch v-model="userForm.enabled"/></el-form-item></div><el-form-item v-if="userForm.role==='user'" label="可见分类"><el-select v-model="userForm.category_ids" multiple collapse-tags style="width:100%" placeholder="选择该账号可见的分类"><el-option v-for="c in categories" :key="c.id" :label="c.name" :value="c.id"/></el-select></el-form-item><el-alert v-else title="管理员默认可以看到全部分类" type="info" :closable="false"/></el-form><template #footer><el-button @click="dialogs.user=false">取消</el-button><el-button type="primary" @click="saveUser">保存账号</el-button></template></el-dialog>
    <el-dialog v-model="dialogs.comfyKey" :title="comfyKeyForm.id?'编辑 ComfyUI 密钥':'新增 ComfyUI 密钥'" width="560px"><el-form label-position="top"><el-form-item label="名称"><el-input v-model="comfyKeyForm.name" placeholder="例如：工作流 A"/></el-form-item><el-form-item :label="comfyKeyForm.id?'新密钥（留空不修改）':'密钥（留空自动生成）'"><el-input v-model="comfyKeyForm.key" type="password" show-password placeholder="建议使用随机长密钥"/></el-form-item><el-form-item label="可访问分类"><el-select v-model="comfyKeyForm.category_ids" multiple collapse-tags style="width:100%" placeholder="不选择表示可访问全部分类"><el-option v-for="c in categories" :key="c.id" :label="c.name" :value="c.id"/></el-select><small class="form-help">留空代表全部分类；选择后，该密钥只能访问和操作这些分类及其素材。</small></el-form-item><el-form-item label="启用"><el-switch v-model="comfyKeyForm.enabled"/></el-form-item></el-form><template #footer><el-button @click="dialogs.comfyKey=false">取消</el-button><el-button type="primary" @click="saveComfyKey">保存密钥</el-button></template></el-dialog>
  </div>
</template>
