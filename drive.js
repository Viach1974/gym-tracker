// Only a public OAuth web client ID belongs here. Never use a client secret.
const CLIENT_ID = '690906677376-26f4b16vcf6cbbch61fvvodph5tj2kcu.apps.googleusercontent.com';
const SCOPE='https://www.googleapis.com/auth/drive.file';
const api='https://www.googleapis.com/drive/v3/files';
const syncKey=KEY+'.drive';
const keepCopies=10;
let token='',epoch=0,busy=false,timer,deadline=0;
const sessionFlag=syncKey+'.session';
let expiryTimer,retryTimer,authPending=false,loadingGoogle=false;
// Store only the short-lived Drive grant, outside exported diary data.
// The non-exportable key protects against copying ciphertext, not same-origin scripts.
function grantDB(action){
  return new Promise((resolve,reject)=>{
    const open=indexedDB.open('gym-tracker-access',1);
    open.onupgradeneeded=()=>open.result.createObjectStore('session');
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const db=open.result,tx=db.transaction('session','readwrite');
      const request=action(tx.objectStore('session'));
      tx.oncomplete=()=>{db.close();resolve(request.result)};
      tx.onabort=()=>{db.close();reject(tx.error)};
    };
  });
}
async function remember(run){
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const bytes=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,new TextEncoder().encode(token));
  if(run===epoch)await grantDB(store=>store.put({key,iv,bytes,deadline},'drive'));
}
function forget(flag){
  epoch++;token='';deadline=0;authPending=false;
  clearTimeout(timer);clearTimeout(expiryTimer);clearTimeout(retryTimer);
  localStorage.setItem(sessionFlag,flag);
  grantDB(store=>store.delete('drive')).catch(()=>{});
}
function loginRequired(){
  driveStatus((hasPending()?'Изменения сохранены только на устройстве. ':'')+
    'Войдите в Google, чтобы продолжить синхронизацию.','login');
}
function expire(){
  forget('expired');loginRequired();
}
function armExpiry(){
  clearTimeout(expiryTimer);
  expiryTimer=setTimeout(expire,Math.max(0,deadline-Date.now()));
}
async function restore(){
  const flag=localStorage.getItem(sessionFlag);
  if(flag!=='active')return localStatus();
  const run=epoch;
  driveStatus('Восстанавливаем подключение…','busy');
  try{
    const saved=await grantDB(store=>store.get('drive'));
    if(run!==epoch)return;
    if(!saved||!(saved.deadline>Date.now()))return expire();
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:saved.iv},saved.key,saved.bytes);
    if(run!==epoch)return;
    token=new TextDecoder().decode(plain);deadline=saved.deadline;
    armExpiry();await resume();
  }catch{if(run===epoch)expire()}
}
function resume(){
  if(authPending||busy)return;
  if(!token)return localStatus();
  if(Date.now()>=deadline)return expire();
  if(state==='error'){driveStatus();return}
  showManualStatus();
}
function showManualStatus(){
  let base={};try{base=JSON.parse(localStorage.getItem(syncKey)||'{}')}catch{}
  if(hasPending()||!base.id)driveStatus('Данные на устройстве. Нажмите «Синхронизировать», чтобы обменяться копиями с Google Диском.','pending');
  else driveStatus('Локальная копия сохранена'+(base.at?' · последняя синхронизация '+new Date(base.at).toLocaleString('ru-RU'):'')+'. Нажмите «Синхронизировать», чтобы проверить Диск.','ready');
}
let message='Данные на этом устройстве. Подключите Google Диск для обмена с другими устройствами.';
let state='local';
const labels={local:'На устройстве',offline:'Без сети',busy:'Синхронизация…',pending:'Не синхронизировано',ready:'Локальная копия',ok:'Синхронизировано',error:'Ошибка синхронизации',login:'Войти в Google'};
function hasPending(){
  try{
    const raw=localStorage.getItem(KEY);
    return !!raw&&JSON.parse(localStorage.getItem(syncKey)||'{}').raw!==raw;
  }catch{return true}
}
function driveStatus(text,next){
  if(text){message=text;state=next||'login'}
  const offline=!navigator.onLine;
  const mode=offline&&state!=='error'?'offline':state;
  const signal=document.getElementById('signal');
  signal.dataset.state=mode;
  signal.textContent=labels[mode];
  const label=document.getElementById('driveState');
  const action=document.getElementById('driveAction');
  if(action){
    action.disabled=offline||authPending||busy||loadingGoogle;
    action.textContent=offline?'Нет сети':mode==='login'?'Войти в Google':token?'Синхронизировать':'Подключить Google Диск';
  }
  const previous=document.getElementById('drivePrevious');
  if(previous)previous.hidden=!localStorage.getItem(syncKey+'.before');
  if(label)label.textContent=mode==='offline'?
    'Нет интернета. '+(hasPending()?'Изменения ждут отправки. ':'')+'После подключения нажмите «Синхронизировать».':message;
}
function localStatus(){
  if(localStorage.getItem(sessionFlag)!=='off'&&(localStorage.getItem(syncKey)||localStorage.getItem(sessionFlag)))return loginRequired();
  if(hasPending())driveStatus('Изменения на устройстве. Подключите Диск, чтобы отправить их.','pending');
  else driveStatus('Для обмена между устройствами подключите Google Диск.','local');
}
function driveStop(){
  forget('off');
  localStatus();
}
function driveConnect(){
  if(authPending||busy)return;
  if(!navigator.onLine)return driveStatus();
  if(!CLIENT_ID)return driveStatus('Подключение пока не настроено. Нужен идентификатор приложения Google.');
  if(token&&deadline>Date.now())return synchronize(true);
  if(!window.google?.accounts?.oauth2){
    driveStatus('Загружаем вход Google…','busy');prepareGoogle();return;
  }
  const attempt=++epoch;
  authPending=true;
  driveStatus('Подтвердите вход в окне Google.','busy');
  try{google.accounts.oauth2.initTokenClient({client_id:CLIENT_ID,scope:SCOPE,include_granted_scopes:false,
    error_callback:()=>{if(attempt===epoch){authPending=false;driveStatus('Окно входа закрыто или заблокировано. Повторите вход.');}},
    callback:r=>{
      if(epoch!==attempt)return;
      authPending=false;
      if(!r.access_token||!google.accounts.oauth2.hasGrantedAllScopes(r,SCOPE))return driveStatus('Доступ к Диску не предоставлен.');
      token=r.access_token;deadline=Date.now()+Number(r.expires_in)*1000-30000;
      armExpiry();
      localStorage.setItem(sessionFlag,'active');
      remember(attempt).catch(()=>{if(attempt===epoch)localStorage.setItem(sessionFlag,'expired')});
      synchronize(true);
    }}).requestAccessToken()}catch{authPending=false;driveStatus('Не удалось открыть вход Google. Повторите попытку.')}
}
async function request(url,run,options={}){
  if(run!==epoch||!token)throw Error('Отключено');
  const response=await fetch(url,{...options,headers:{Authorization:'Bearer '+token},cache:'no-store',signal:AbortSignal.timeout(30000)});
  if(run!==epoch)throw Error('Отключено');
  if(response.status===401){expire();throw Error('Войдите в Google заново.')}
  if(!response.ok)throw Error('Ошибка Google Диска ('+response.status+').');
  return response.json();
}
async function listFiles(kind,run){
  const files=[];
  const params=new URLSearchParams({q:"trashed = false and appProperties has { key='gymTracker' and value='"+kind+"' }",
    fields:'nextPageToken,incompleteSearch,files(id,name,parents,ownedByMe,createdTime,appProperties)',spaces:'drive',pageSize:'1000'});
  for(;;){
    const page=await request(api+'?'+params,run);
    if(page.incompleteSearch)throw Error('Не удалось проверить все копии.');
    files.push(...page.files);
    if(!page.nextPageToken)return files;
    params.set('pageToken',page.nextPageToken);
  }
}
function tips(files){
  const parents=new Set(files.flatMap(f=>(f.appProperties.parent||'').split(',')));
  return files.filter(f=>!parents.has(f.id));
}
// Follow the parent chain rather than relying on clocks on different devices.
// Remove oldest first so an interrupted cleanup never splits the history.
async function trimHistory(files,latest,run){
  if(files.length<=keepCopies)return;
  const heads=tips(files);
  if(heads.length!==1||heads[0].id!==latest)return;
  const byId=new Map(files.map(f=>[f.id,f]));
  const chain=[];
  const folderId=heads[0].parents?.[0];
  if(!folderId)return;
  let node=heads[0];
  while(node){
    if(!byId.delete(node.id)||node.parents?.[0]!==folderId||
       node.appProperties?.gymTracker!=='snapshot1'||!node.ownedByMe)return;
    chain.push(node);
    node=byId.get(node.appProperties.parent);
  }
  if(byId.size)return;
  const folders=await listFiles('folder1',run);
  if(!folders.some(f=>f.id===folderId&&f.ownedByMe))return;
  for(const old of chain.slice(keepCopies).reverse()){
    if(!/^gym-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z\.json$/.test(old.name))return;
    if(run!==epoch||!navigator.onLine)return;
    await request(api+'/'+encodeURIComponent(old.id)+'?fields=id,trashed',run,{
      method:'PATCH',body:new Blob([JSON.stringify({trashed:true})],{type:'application/json'})
    });
  }
}
async function upload(raw,parent,run){
  const folders=await listFiles('folder1',run);
  const folder=folders[0]||await request(api+'?fields=id',run,{method:'POST',body:new Blob([JSON.stringify({
    name:'Дневник тренировок',mimeType:'application/vnd.google-apps.folder',appProperties:{gymTracker:'folder1'}
  })],{type:'application/json'})});
  const form=new FormData();
  const meta={name:'gym-'+new Date().toISOString().replaceAll(':','-')+'.json',parents:[folder.id],
    appProperties:{gymTracker:'snapshot1',parent:parent||'root'}};
  form.append('metadata',new Blob([JSON.stringify(meta)],{type:'application/json'}));
  form.append('file',new Blob([raw],{type:'application/json'}));
  return request('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,parents',run,{method:'POST',body:form});
}
function driveChanged(){
  if(busy)return;
  if(!token)return localStatus();
  if(Date.now()>=deadline)return expire();
  showManualStatus();
}
function completedCount(value){return Object.values(value?.sessions||{}).filter(s=>s?.completed).length}
function chooseConflict(local,remote,head){
  const dialog=document.getElementById('driveConflict');
  const here=completedCount(local),there=completedCount(remote);
  document.getElementById('conflictLocal').textContent='На устройстве: '+here+' завершённых тренировок.';
  document.getElementById('conflictRemote').textContent='На Диске: '+there+' завершённых тренировок · '+new Date(head.createdTime).toLocaleString('ru-RU')+'.';
  return new Promise(resolve=>{
    let settled=false;
    const finish=value=>{if(settled)return;settled=true;dialog.removeEventListener('close',close);resolve(value)};
    const close=()=>finish('cancel');
    const pick=value=>{finish(value);dialog.close()};
    dialog.addEventListener('close',close,{once:true});
    document.getElementById('chooseLocal').onclick=()=>{if(here<there&&!confirm('На устройстве меньше тренировок. Сделать эту копию новой версией на Диске? Старая облачная версия пока сохранится в истории.'))return;pick('local')};
    document.getElementById('chooseRemote').onclick=()=>{if(there<here&&!confirm('На Диске меньше тренировок. Заменить локальную копию? Текущая копия будет сохранена отдельно.'))return;pick('remote')};
    document.getElementById('chooseCancel').onclick=()=>pick('cancel');
    dialog.showModal();
  });
}
function downloadPrevious(){
  const raw=localStorage.getItem(syncKey+'.before');if(!raw)return;
  const blob=new Blob([raw],{type:'application/json'}),a=document.createElement('a');
  a.href=URL.createObjectURL(blob);a.download='gym-before-sync-'+todayStr()+'.json';a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
async function ensureSameHead(head,run){
  const fresh=tips(await listFiles('snapshot1',run));
  if(fresh.length!==1||fresh[0].id!==head.id)throw Error('На Диске появилась ещё одна версия. Нажмите «Синхронизировать» снова.');
}
async function synchronize(manual){
  if(!manual||busy||!token||!navigator.onLine)return;
  if(Date.now()>=deadline)return expire();
  const run=epoch;
  busy=true;
  const raw=JSON.stringify(data);
  const unchanged=()=>run===epoch&&raw===JSON.stringify(data)&&(!localStorage.getItem(KEY)||localStorage.getItem(KEY)===raw);
  try{
    driveStatus('Проверяем версии…','busy');
    if(!unchanged())throw Error('Обновите страницу. Данные изменены в другой вкладке.');
    const base=JSON.parse(localStorage.getItem(syncKey)||'{}');
    const files=await listFiles('snapshot1',run);
    if(!unchanged())return;
    const heads=tips(files);
    if(heads.length>1||(!heads.length&&files.length))throw Error('На Диске несколько независимых версий. Скачайте локальную копию и сравните файлы в папке «Дневник тренировок». Синхронизация остановлена.');
    const head=heads[0];
    let latest=head;
    const missing=base.id&&!files.some(f=>f.id===base.id);
    if(missing&&(!head||(base.folder&&base.folder!==head.parents?.[0])))
      throw Error('Папка дневника не найдена. Проверьте аккаунт Google и корзину Диска.');
    if(missing&&!base.folder&&(!manual||!confirm('Предыдущая копия больше не хранится на Диске. Проверьте аккаунт Google. Сравнить данные с последней копией?')))
      throw Error('Проверьте аккаунт и нажмите «Синхронизировать» для сравнения версий.');
    if(head&&head.id!==base.id){
      const remote=await request(api+'/'+encodeURIComponent(head.id)+'?alt=media',run);
      if(!remote?.sessions||!remote.meta||!remote.settings)throw Error('Неверный формат облачной копии.');
      if(!unchanged())return;
      const incoming=JSON.stringify(remote);
      let selected='remote';
      if(incoming!==raw){
        const dirty=base.raw!==raw&&!!localStorage.getItem(KEY);
        if(dirty||!base.id||completedCount(remote)<completedCount(data)){
          selected=await chooseConflict(data,remote,head);
          if(!unchanged())throw Error('Данные изменились во время выбора. Повторите синхронизацию.');
          if(selected==='cancel'){driveStatus('Обмен отменён. Обе копии сохранены без изменений.','pending');return}
          await ensureSameHead(head,run);
          if(!unchanged())throw Error('Данные изменились во время проверки. Повторите синхронизацию.');
        }
        if(selected==='local'){
          const result=await upload(raw,head.id,run);
          if(run!==epoch)return;
          latest=result;
          localStorage.setItem(syncKey,JSON.stringify({id:result.id,raw,folder:result.parents?.[0],at:Date.now()}));
          if(!unchanged())return;
        }else{
          if(document.querySelector('dialog[open],input:focus'))throw Error('Завершите редактирование перед загрузкой.');
          localStorage.setItem(syncKey+'.before',raw);
          localStorage.setItem(KEY,incoming);data=remote;
          localStorage.setItem(BKEY,incoming);
          localStorage.setItem(syncKey,JSON.stringify({id:head.id,raw:incoming,folder:head.parents?.[0],at:Date.now()}));
          render();
        }
      }else localStorage.setItem(syncKey,JSON.stringify({id:head.id,raw:incoming,folder:head.parents?.[0],at:Date.now()}));
    }else if(!head||base.raw!==raw){
      if(!head&&!confirm('Создать первую копию текущего дневника в вашем Google Диске?')){driveStatus('Создание копии отменено. Данные на устройстве.','pending');return}
      const result=await upload(raw,head?.id,run);
      if(run!==epoch)return;
      latest=result;
      localStorage.setItem(syncKey,JSON.stringify({id:result.id,raw,folder:result.parents?.[0],at:Date.now()}));
      if(!unchanged())return;
    }else if(head){
      localStorage.setItem(syncKey,JSON.stringify({...base,folder:base.folder||head.parents?.[0],at:Date.now()}));
    }
    driveStatus('Синхронизировано · '+new Date().toLocaleTimeString('ru-RU'),'ok');
    if(files.length+(latest===head?0:1)>keepCopies){
      try{
        const current=latest===head?files:await listFiles('snapshot1',run);
        await trimHistory(current,latest.id,run);
      }catch{
        if(run===epoch&&state==='ok')driveStatus('Данные синхронизированы. Очистку старых копий повторим при следующей проверке.','ok');
      }
    }
  }catch(e){
    if(run===epoch){
      driveStatus((e.name==='Error'?e.message:'Сбой связи или недостаточно места.')+' Синхронизация не завершена.','error');
    }
  }finally{
    busy=false;
    if(run===epoch){if(state==='busy')showManualStatus();else driveStatus()}
  }
}
window.addEventListener('offline',()=>driveStatus());
function prepareGoogle(){
  if(!navigator.onLine||loadingGoogle||window.google?.accounts?.oauth2)return;
  loadingGoogle=true;
  const script=document.createElement('script');
  script.src='https://accounts.google.com/gsi/client';
  script.onload=()=>{loadingGoogle=false;if(!token&&state==='busy'&&!authPending)driveStatus('Для подключения нажмите «Войти в Google».')};
  script.onerror=()=>{loadingGoogle=false;if(!token&&state==='busy')driveStatus('Нет связи с Google. Проверьте интернет.','error')};
  document.head.append(script);
}
window.addEventListener('online',()=>resume());
window.addEventListener('focus',()=>resume());
window.addEventListener('storage',event=>{
  if(event.key!==sessionFlag)return;
  epoch++;token='';clearTimeout(expiryTimer);authPending=false;localStatus();
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)resume()});

restore();
