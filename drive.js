// Only a public OAuth web client ID belongs here. Never use a client secret.
const CLIENT_ID = '690906677376-26f4b16vcf6cbbch61fvvodph5tj2kcu.apps.googleusercontent.com';
const SCOPE='https://www.googleapis.com/auth/drive.file';
const api='https://www.googleapis.com/drive/v3/files';
const syncKey=KEY+'.drive';
let token='',epoch=0,busy=false,timer,deadline=0;
let message='Данные на этом устройстве. Подключите Google Диск для обмена с другими устройствами.';
let state='local';
const labels={local:'На устройстве',offline:'Без сети',busy:'Синхронизация…',pending:'Ожидает отправки',ok:'Синхронизировано',error:'Ошибка синхронизации',login:'Войти в Google'};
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
  if(label)label.textContent=mode==='offline'?
    'Нет интернета. '+(hasPending()?'Изменения ждут отправки. ':'')+'После подключения проверьте статус Google Диска.':message;
}
function localStatus(){
  if(hasPending())driveStatus('Изменения на устройстве. Подключите Диск, чтобы отправить их.','pending');
  else driveStatus('Для обмена между устройствами подключите Google Диск.','local');
}
function driveStop(){
  epoch++; token='';clearTimeout(timer);
  localStatus();
}
function driveConnect(){
  if(!navigator.onLine)return driveStatus();
  if(!CLIENT_ID)return driveStatus('Подключение пока не настроено. Нужен идентификатор приложения Google.');
  if(token&&deadline>Date.now())return synchronize(true);
  if(!window.google?.accounts?.oauth2){
    driveStatus('Загружаем вход Google…','busy');
    const script=document.createElement('script');
    script.src='https://accounts.google.com/gsi/client';
    script.onload=()=>driveStatus('Нажмите «Подключить / синхронизировать» ещё раз для входа в Google.');
    script.onerror=()=>driveStatus('Нет связи с Google. Проверьте интернет.','error');
    document.head.append(script);return;
  }
  const attempt=++epoch;
  google.accounts.oauth2.initTokenClient({client_id:CLIENT_ID,scope:SCOPE,include_granted_scopes:false,
    error_callback:()=>driveStatus('Окно входа закрыто или заблокировано.'),
    callback:r=>{
      if(epoch!==attempt)return;
      if(!r.access_token||!google.accounts.oauth2.hasGrantedAllScopes(r,SCOPE))return driveStatus('Доступ к Диску не предоставлен.');
      token=r.access_token;deadline=Date.now()+Number(r.expires_in)*1000-30000;
      synchronize(true);
    }}).requestAccessToken();
}
async function request(url,run,options={}){
  if(run!==epoch||!token)throw Error('Отключено');
  const response=await fetch(url,{...options,headers:{Authorization:'Bearer '+token},cache:'no-store',signal:AbortSignal.timeout(30000)});
  if(run!==epoch)throw Error('Отключено');
  if(response.status===401){token='';throw Error('Войдите в Google заново.')}
  if(!response.ok)throw Error('Ошибка Google Диска ('+response.status+').');
  return response.json();
}
async function listFiles(kind,run){
  const files=[];
  const params=new URLSearchParams({q:"trashed = false and appProperties has { key='gymTracker' and value='"+kind+"' }",
    fields:'nextPageToken,incompleteSearch,files(id,createdTime,appProperties)',spaces:'drive',pageSize:'1000'});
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
  return request('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',run,{method:'POST',body:form});
}
function driveChanged(){
  clearTimeout(timer);
  driveStatus(token?'Запись сохранена на устройстве. Ожидается синхронизация…':'Запись сохранена на устройстве. Подключите Google Диск для отправки.','pending');
  if(!token||!navigator.onLine)return;
  timer=setTimeout(()=>synchronize(false),5000);
}
async function synchronize(manual){
  if(busy||!token||!navigator.onLine)return;
  if(Date.now()>=deadline){token='';return driveStatus('Срок доступа истёк. Войдите в Google заново.')}
  if(document.querySelector('dialog[open],input:focus')&&!manual&&!hasPending())return;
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
    if(base.id&&!files.some(f=>f.id===base.id))throw Error('Предыдущая копия не найдена. Проверьте аккаунт и корзину Диска.');
    const heads=tips(files);
    if(heads.length>1||(!heads.length&&files.length))throw Error('На Диске несколько независимых версий. Скачайте локальную копию и сравните файлы в папке «Дневник тренировок». Автозапись остановлена.');
    const head=heads[0];
    if(head&&head.id!==base.id){
      const remote=await request(api+'/'+encodeURIComponent(head.id)+'?alt=media',run);
      if(!remote?.sessions||!remote.meta||!remote.settings)throw Error('Неверный формат облачной копии.');
      if(!unchanged())return;
      const incoming=JSON.stringify(remote);
      if(incoming!==raw){
        const dirty=base.raw!==raw&&!!localStorage.getItem(KEY);
        if(dirty||!base.id){
          if(!manual||!confirm('На Диске есть другая версия от '+new Date(head.createdTime).toLocaleString('ru-RU')+'. Загрузить её на устройство? Текущая версия останется в браузере отдельной копией. Для сохранения в файл сначала нажмите «Отмена» и скачайте копию.'))throw Error('Версии различаются. Скачайте локальную копию и нажмите «Синхронизировать».');
        }
        if(document.querySelector('dialog[open],input:focus'))throw Error('Завершите редактирование перед загрузкой.');
        localStorage.setItem(syncKey+'.before',raw);
        localStorage.setItem(KEY,incoming);data=remote;
        localStorage.setItem(BKEY,incoming);
        render();
      }
      localStorage.setItem(syncKey,JSON.stringify({id:head.id,raw:incoming}));
    }else if(!head||base.raw!==raw){
      if(!head&&(!manual||!confirm('Создать первую копию текущего дневника в вашем Google Диске? Если у вас есть файл с другого устройства, сначала загрузите его в разделе «Ещё».')))return driveStop();
      const result=await upload(raw,head?.id,run);
      if(run!==epoch)return;
      localStorage.setItem(syncKey,JSON.stringify({id:result.id,raw}));
      if(!unchanged())return driveChanged();
    }
    driveStatus('Синхронизировано · '+new Date().toLocaleTimeString('ru-RU'),'ok');
  }catch(e){
    if(run===epoch)driveStatus((e.name==='Error'?e.message:'Сбой связи или недостаточно места.')+' Синхронизация не завершена.','error');
  }finally{
    busy=false;
    if(run===epoch&&state==='busy')driveChanged();
  }
}
setInterval(()=>{if(!document.hidden)synchronize(false)},90000);
window.addEventListener('offline',()=>driveStatus());
window.addEventListener('online',()=>token?synchronize(false):localStatus());
window.addEventListener('focus',()=>{if(token)synchronize(false)});
document.addEventListener('visibilitychange',()=>{
  if(token&&(!document.hidden||hasPending()))synchronize(false);
});
localStatus();
