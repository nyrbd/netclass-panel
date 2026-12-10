'use strict';
const $=id=>document.getElementById(id);
const show=(id,visible)=>{$(id).hidden=!visible};
const msg=value=>{($('dashboard').hidden ? $('loginError') : $('status')).textContent=value};
const el=(tag,text='',css='')=>{const e=document.createElement(tag);e.textContent=text;e.className=css;return e};
function action(text,fn,css='quiet'){const b=el('button',text,css);b.type='button';b.onclick=()=>run(fn);return b}
async function run(fn){try{await fn()}catch(e){msg(e.message)}}
const api = netclassRequest;
let logged=false, kind='', selectedPC=0, viewPC=0, imageURL='';
let stateRequest=0, polling=false, retryState=true;
const localTime=ts=>new Date(ts*1000).toLocaleTimeString('kk-KZ',{hour:'2-digit',minute:'2-digit'});
const stamp=ts=>new Date(ts*1000).toLocaleString('kk-KZ');
const remaining=s=>Math.floor(s/60)+' мин '+String(s%60).padStart(2,'0')+' с';
function loginView(yes){if(!yes){samples.clear();currentState=null}logged=yes;show('login',!yes);show('dashboard',yes);if(!yes)document.querySelectorAll('dialog[open]').forEach(d=>d.close())}
function filterPCs(){
 const term=$('pcSearch').value.trim().toLocaleLowerCase();
 const state=$('pcFilter').value;
 const tiles=Array.from($('pcs').querySelectorAll('.tile'));
 for(const tile of tiles){
  tile.hidden=!tile.dataset.search.includes(term) ||
   (state!=='all' && !tile.dataset.states.split(' ').includes(state));
 }
 $('noMatch').hidden=!tiles.length || tiles.some(tile=>!tile.hidden);
}
$('pcSearch').oninput=filterPCs;
$('pcFilter').onchange=filterPCs;
let selectedDetail = null;
let currentState = null;
const samples = new Map();
const tabNames = {desk:'Компьютерлер', wifi:'Wi-Fi желісі', health:'Диагностика', pkt:'PKT агенті', events:'Оқиғалар журналы'};

function selectTab(tab) {
  if (!Object.hasOwn(tabNames,tab)) return;
  for (const button of $('nav').querySelectorAll('[data-tab]')) {
    const active = button.dataset.tab === tab;
    button.setAttribute('aria-pressed', String(active));
    show(button.dataset.tab, active);
  }
  $('sectionTitle').textContent = tabNames[tab];
  $('dashboard').dataset.tab = tab;
}
function gauge(label, value) {
  const block = el('div','','gauge');
  block.append(el('span',label),el('strong',Number.isFinite(value) ? value+'%' : '—'));
  if (Number.isFinite(value)) {
    const bar = el('meter');
    bar.min=0; bar.max=100; bar.value=value;
    bar.setAttribute('aria-label',label);
    block.append(bar);
  }
  return block;
}
function rememberReading(pc) {
  if (!pc.agent_at) return;
  const series = samples.get(pc.id) || [];
  if (series.at(-1)?.at === pc.agent_at) return;
  series.push({at:pc.agent_at,ram:pc.ram,disk:pc.disk});
  if (series.length>24) series.shift();
  samples.set(pc.id,series);
}
function drawDetail() {
  const pc = currentState?.pcs.find(p=>p.id===selectedDetail);
  if (!pc) return;
  $('detailName').textContent = pc.name;
  const fresh = pc.agent_at > currentState.now-25;
  const body = $('detailBody');
  const gauges = el('div','','gauges');
  gauges.append(gauge('Жедел жад',pc.ram),gauge('Диск',pc.disk));
  body.replaceChildren(el('p',fresh?'Агент желіде':pc.agent_at?'Агенттен жаңа есеп жоқ':'Агент есебі күтілуде','pill'),gauges);
  const facts = el('dl','','facts');
  for (const [name,value] of [
    ['Соңғы IP',pc.agent_ip || pc.ip || 'Анықталмады'],
    ['Агенттің соңғы есебі',pc.agent_at ? stamp(pc.agent_at) : 'Есеп жоқ'],
    ['Браузердің соңғы байланысы',pc.browser_at ? stamp(pc.browser_at) : 'Байланыс болмаған'],
    ['Сеанс',pc.until_ts>currentState.now ? remaining(pc.until_ts-currentState.now) : 'Жабық']
  ]) {
    const line=el('div'); line.append(el('dt',name),el('dd',value)); facts.append(line);
  }
  body.append(facts);
  const readings=(samples.get(pc.id)||[]).filter(r=>Number.isFinite(r.ram));
  if (readings.length>1) {
    body.append(el('h3','Соңғы RAM өлшемдері'));
    const chart=el('div','','bars');
    chart.setAttribute('aria-label','Соңғы '+readings.length+' өлшем');
    for(const r of readings){
      const col=el('progress'); col.max=100; col.value=r.ram;
      col.title=localTime(r.at)+' · '+r.ram+'%'; col.setAttribute('aria-label',col.title); chart.append(col);
    }
    body.append(chart);
  }
}
function openDetail(id) {
  selectedDetail=id;
  drawDetail();
  $('pcDetail').showModal();
}
function drawJournal() {
  const term=$('eventFilter').value.toLocaleLowerCase().trim();
  const events=(currentState?.events || []).filter(e=>(stamp(e.at)+' '+e.msg).toLocaleLowerCase().includes(term));
  const rows=events.map(e=>{
    const row=el('div','','event-line');
    row.append(el('time',stamp(e.at)),el('span',e.msg)); return row;
  });
  $('history').replaceChildren(...(rows.length?rows:[el('p',term?'Оқиға табылмады.':'Журнал әзірге бос.')]));
}
$('eventFilter').oninput=drawJournal;
$('pcDetail').onclose=()=>{selectedDetail=null};
$('agentSetup').onclick=()=>{
  $('agentCommand').textContent='cd ~/Downloads\npython3 diagnostic_agent.py --server '+location.origin;
  $('agentDialog').showModal();
};
$('navSize').onclick=()=>{
  const collapsed=$('dashboard').classList.toggle('compact');
  $('navSize').setAttribute('aria-expanded',String(!collapsed));
};
function setLab(campus) {
  show('campusMode', campus); show('vlanMode', !campus);
  $('chooseCampus').setAttribute('aria-pressed',String(campus));
  $('chooseVlan').setAttribute('aria-pressed',String(!campus));
}
$('chooseCampus').onclick=()=>setLab(true);
$('chooseVlan').onclick=()=>setLab(false);
function campusSize(){
  const extra=Number($('campusPC').checked)+2*Number($('campusNat').checked);
  $('campusSize').textContent=(13+extra)+' құрылғы · '+(15+extra)+' байланыс';
}
$('campusPC').onchange=campusSize;
$('campusNat').onchange=campusSize;
campusSize();

function render(s){
 currentState=s;
 const t=s.now,issues=[];
 $('requestCount').textContent=s.requests.length+' сұрау';
 const items=s.requests.map(r=>{
  const item=el('article','','requestItem'), info=el('div'), buttons=el('div','','row');
  info.append(el('strong',r.name+' · '+r.minutes+' минут'),el('p',localTime(r.created)+(r.note?' · '+r.note:'')));
  for(const [decision,title,css] of [['approved','Мақұлдау',''],['denied','Қабылдамау','quiet']]){
   buttons.append(action(title,async()=>{await api('decide',{id:r.id,decision});await refresh()},css))
  }
  item.append(info,buttons);return item;
 });
 $('requests').replaceChildren(...(items.length?items:[el('p','Жаңа сұрау жоқ.')]));

 $('pcs').replaceChildren();$('aps').replaceChildren();$('metrics').replaceChildren();
 for(const pc of s.pcs){
  const latest=Math.max(pc.agent_at,pc.browser_at),online=latest>t-25,active=pc.until_ts>t;
  const tile=el('article','','tile'),head=el('div','','heading');
  tile.dataset.search=[pc.name,pc.ip,pc.agent_ip].filter(Boolean).join(' ').toLocaleLowerCase();
  tile.dataset.states=[online?'online':latest?'lost':'new', active?'active':''].join(' ');
  head.append(el('h3',pc.name),el('span',online?'Желіде':latest?'Байланыс үзілді':'Тіркелуді күтуде','pill'+(online?'':' neutral')));tile.append(head);
  tile.append(el('p',pc.agent_ip||pc.ip||'IP күтілуде','mono'),
   el('b',active?remaining(pc.until_ts-t):'Белсенді сеанс жоқ','time'));
  if(active)tile.append(el('p',pc.minutes+' минут берілген · '+localTime(pc.until_ts)+' дейін'));
  if(latest&&!online)issues.push(pc.name+' · '+stamp(latest)+' соңғы хабар. ПК қуатын және желіні тексер.');
  if(pc.agent_at&&pc.agent_at<t-25&&pc.browser_at>t-25)issues.push(pc.name+' · Браузер желіде, ПК агентінен хабар жоқ.');
  if(pc.agent_at>t-25&&pc.disk>=90)issues.push(pc.name+' · Жүйелік диск '+pc.disk+'% толған.');
  if(pc.agent_at>t-25&&pc.ram>=90)issues.push(pc.name+' · Жедел жадтың '+pc.ram+'% қолданылуда.');
  rememberReading(pc);
  const card=el('article','','metric-card');
  const title=el('div','','heading');
  title.append(el('strong',pc.name),action('Диагностика',()=>openDetail(pc.id)));
  const gauges=el('div','','gauges');
  gauges.append(gauge('RAM',pc.ram),gauge('Диск',pc.disk));
  card.append(title,gauges,el('small',pc.agent_at?'Соңғы есеп · '+stamp(pc.agent_at):'Агент есебі күтілуде'));
  $('metrics').append(card);
  const row=el('div','','row');
  row.append(action('Уақыт беру',()=>{selectedPC=pc.id;$('sessionName').textContent=pc.name;$('session').showModal()},''));
  if(active)row.append(action('Тоқтату',async()=>{await api('session',{id:pc.id,minutes:0});await refresh()},'quiet danger'));
  if(pc.sharing)row.append(action('Экранды көру',async()=>{viewPC=pc.id;$('viewName').textContent=pc.name;$('viewer').showModal();await updateImage()}));
  row.append(action('Диагностика',()=>openDetail(pc.id)));
  tile.append(row);$('pcs').append(tile);
 }
 filterPCs();
 if(!s.pcs.length)$('pcs').append(el('p','Алғашқы ПК-ны қосып, кодын клиентке енгіз.'));
 let wf=0;
 for(const ap of s.aps){
  const fresh=ap.seen>t-45;const card=el('article','','tile');
  card.append(el('h3',ap.name),el('p',fresh?'Соңғы есеп · '+stamp(ap.seen):ap.seen?'Соңғы белгілі күй · '+stamp(ap.seen):'OpenWrt есебін күтуде'));
  if(fresh)wf+=ap.stations.length;
  if(ap.seen&&!fresh)issues.push(ap.name+' · 45 секундтан бері есеп жоқ. Нүктені және жинаушыны тексер.');
  if(fresh&&!ap.stations.length)card.append(el('p','Қосылған Wi-Fi клиенті жоқ.'));
  const table=el('table','','wifi-table');
  if(ap.stations.length){
   const header=table.createTHead().insertRow();
   for(const label of ['Құрылғы / MAC','IP','Сигнал']){
    const th=el('th',label); th.scope='col'; header.append(th);
   }
  }
  const entries=table.createTBody();
  for(const station of ap.stations){
   const match=station.ip?s.pcs.find(pc=>(pc.ip===station.ip&&pc.browser_at>t-25)||(pc.agent_ip===station.ip&&pc.agent_at>t-25)):null;
   const entry=entries.insertRow();
   const name=entry.insertCell();
   if(match) name.append(el('strong',match.name));
   name.append(el('small',station.mac,'mono'));
   entry.insertCell().textContent=station.ip || '—';
   entry.insertCell().textContent=station.rssi===null?'—':station.rssi+' dBm';
   if(fresh&&station.rssi!==null&&station.rssi< -75)issues.push(ap.name+' · '+station.mac+' сигналы әлсіз ('+station.rssi+' dBm).');
  }
  if(ap.stations.length) card.append(table);
  $('aps').append(card);
 }
 if(!s.aps.length)$('aps').append(el('p','Нүкте қосқан соң OpenWrt жинаушысына тіркеу кодын бер.'));
 if(!$('metrics').children.length)$('metrics').append(el('p','Агент орнатылған ПК мәлімет жібергенде RAM және диск көрсеткіші шығады.'));
 $('issues').replaceChildren(...(issues.length?issues.map(x=>el('div',x,'warning')):[el('p',!s.pcs.length&&!s.aps.length?'Диагностикаға құрылғы қос.':'Алынған деректерде белсенді ескерту жоқ.')]));
 $('mPC').textContent=s.pcs.length;$('mTime').textContent=s.pcs.filter(p=>p.until_ts>t).length;$('mWifi').textContent=wf;$('mIssue').textContent=issues.length;
 $('agentCount').textContent=s.pcs.filter(pc=>pc.agent_at>t-25).length+' белсенді агент';
 drawJournal();
 if (selectedDetail!==null) drawDetail();
}
async function refresh(){
 const request = ++stateRequest;
 polling = true;
 try {
  const state = await api('state');
  if (request !== stateRequest) return;
  if (!Number.isFinite(state.now) || !['pcs','aps','events','requests'].every(k =>
      Array.isArray(state[k]) && state[k].every(v => v && typeof v === 'object')) ||
      !state.aps.every(ap => Array.isArray(ap.stations) && ap.stations.every(v => v && typeof v === 'object'))) {
   throw new Error('Басқару деректері толық келмеді.');
  }
  render(state);
  loginView(true);
  retryState = true;
  $('loginError').textContent = '';
  $('connection').textContent = 'Сервермен байланыс бар';
  $('connection').dataset.state = 'ok';
  $('syncError').textContent = '';
 } catch (e) {
  if (request !== stateRequest) return;
  if (e.status===401 || e.status===403) {
   retryState = false;
   loginView(false);
   if (e.status===403) msg(e.message);
  } else {
   $('connection').textContent = 'Деректер жаңартылмады';
   $('connection').dataset.state = 'offline';
   if (logged) $('syncError').textContent = e.message;
   else msg(e.message);
  }
 } finally {
  if (request === stateRequest) polling = false;
 }
}
async function updateImage(){
 const id=viewPC;if(!id)return;
 try{
  const res=await fetch('/api/frame/'+id);if(!res.ok)throw Error();
  const blob=await res.blob();if(id!==viewPC)return;
  const image=el('img');image.alt='Клиент көрсетіп отырған экран';
  const old=imageURL;imageURL=URL.createObjectURL(blob);image.src=imageURL;
  $('imageBox').replaceChildren(image);if(old)URL.revokeObjectURL(old);$('viewStatus').textContent='';
 }catch{if(id===viewPC){$('imageBox').replaceChildren();$('viewStatus').textContent='Көрсетілім аяқталды немесе байланыс үзілді.'}}
}
$('viewer').onclose=()=>{viewPC=0;$('imageBox').replaceChildren();if(imageURL)URL.revokeObjectURL(imageURL);imageURL=''};
document.querySelectorAll('.close').forEach(b=>b.onclick=()=>b.closest('dialog').close());
$('nav').onclick=e=>selectTab(e.target.closest('[data-tab]')?.dataset.tab);
selectTab('desk');
$('auth').onsubmit=e=>{e.preventDefault();run(async()=>{await api('login',{password:$('pw').value});retryState=true;$('pw').value='';msg('');await refresh()})};
$('logout').onclick=()=>run(async()=>{await api('logout',{});stateRequest++;polling=false;retryState=false;loginView(false);msg('')});
for(const [id,key,title] of [['addPC','pcs','Жаңа компьютер'],['addAP','aps','Жаңа Wi-Fi нүктесі']]){
 $(id).onclick=()=>{kind=key;$('newtitle').textContent=title;$('newName').value='';$('new').showModal()};
}
$('newform').onsubmit=e=>{e.preventDefault();run(async()=>{const result=await api(kind,{name:$('newName').value});$('new').close();
 $('token').textContent=result.token;$('instructions').textContent=kind==='pcs'?'Клиент ПК-да /men бетін ашып, осы кодты енгіз. Windows агентіне де осы код керек.':'Осы кодты OpenWrt жинаушысының token файлына сақта.';
 $('secret').showModal();await refresh()})};
$('secret').onclose=()=>{$('token').textContent=''};
$('copyToken').onclick=()=>run(()=>navigator.clipboard.writeText($('token').textContent));
$('timeform').onsubmit=e=>{e.preventDefault();run(async()=>{await api('session',{id:selectedPC,minutes:Number($('minutes').value)});$('session').close();await refresh()})};
function addGroup(v=10,n=2,net='192.168.10.0/24'){
 const box=el('div','','formrow');
 for(const [title,val,cls,type] of [['VLAN',v,'vlan','number'],['ПК саны',n,'count','number'],['Ішкі желі',net,'network','text']]){
  const l=el('label',title),i=el('input');i.value=val;i.type=type;i.className=cls;i.required=true;l.append(i);box.append(l)
 }
 box.append(action('Алу',()=>box.remove()));$('groups').append(box);
}
$('addGroup').onclick=()=>{const id=10*($('groups').children.length+1);addGroup(id,2,'192.168.'+id+'.0/24')};
async function build(plan){
 msg('PKT жасалып жатыр…');
 const file=await api('pkt',plan,{binary:true,timeout:120000}),url=URL.createObjectURL(file),a=document.createElement('a');
 a.href=url;a.download=plan.title+'.pkt';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);msg('Файл жасалды және құрылымы тексерілді.');await refresh();
}
$('build').onsubmit=e=>{e.preventDefault();run(()=>build({title:$('labName').value,dhcp:$('dhcp').value==='yes',groups:Array.from($('groups').children,g=>({vlan:+g.querySelector('.vlan').value,pcs:+g.querySelector('.count').value,network:g.querySelector('.network').value}))}))};
addGroup();addGroup(20,2,'192.168.20.0/24');
for (const holder of document.querySelectorAll('[data-lab-evidence]')) {
 holder.append($('labEvidence').content.cloneNode(true));
}
refresh();
setInterval(()=>{if(retryState && !polling)refresh()},4000);setInterval(updateImage,2200);

function campusPlan(){
 return {title:'College_DHCP_NAT',profile:'campus_dhcp',nat:$('campusNat').checked,vlan20_pc:$('campusPC').checked};
}
$('campusBuild').onclick=()=>run(()=>build(campusPlan()));

function setTheme(dark){
 document.body.classList.toggle('dark',dark);
 $('themeBtn').setAttribute('aria-pressed',String(dark));
}
let savedTheme;
try { savedTheme=localStorage.getItem('nc-theme'); } catch {}
setTheme(savedTheme ? savedTheme==='dark' : true);
$('themeBtn').onclick=()=>{
 const dark=!document.body.classList.contains('dark');
 setTheme(dark);
 try { localStorage.setItem('nc-theme',dark?'dark':'light'); } catch {}
};


/* NETCLASS_NOC_MAP_V2 */
(function(){
  function initNOC(){
    const nav = document.getElementById('nav');
    if(!nav || document.getElementById('nocNavBtn')) return;

    // Мәзір батырмаларындағы артық қалқымалы жазуларды (title) алып тастау
    nav.querySelectorAll('button').forEach(b => b.removeAttribute('title'));

    const btn = document.createElement('button');
    btn.id = 'nocNavBtn';
    btn.type = 'button';
    btn.setAttribute('aria-pressed', 'false');
    btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M12 7.5v4.5m0 0-5.5 5m5.5-5 5.5 5"/></svg><span>NOC Карта</span>`;
    nav.appendChild(btn);

    const main = document.querySelector('.main-area') || document.querySelector('main') || document.body;
    const sec = document.createElement('section');
    sec.id = 'nocMapPanel';
    sec.className = 'panel';
    sec.hidden = true;
    sec.innerHTML = `
      <div class="heading">
        <div>
          <span class="eyebrow" style="color:#38bdf8;font-size:11px;font-weight:700;letter-spacing:.08em;">SENIOR SYSADMIN • TEAM LEAD NOC</span>
          <h2 style="margin:4px 0 0;">Желі топологиясы және Қауіпсіздік орталығы</h2>
        </div>
        <div class="row" style="margin:0;">
          <button type="button" class="quiet" id="nocBackupBtn">Конфигті сақтау</button>
          <button type="button" id="nocAuditBtn">Қауіпсіздік тексеруі</button>
        </div>
      </div>

      <div class="noc-grid">
        <div class="noc-map-box">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <strong style="font-size:14px;">Тірі кампус топологиясы (Құрылғыны басып тексер)</strong>
            <span class="noc-badge-ok">● Барлық байланыс белсенді</span>
          </div>
          <svg viewBox="0 0 640 310" style="width:100%;height:auto;display:block;">
            <defs>
              <linearGradient id="linkGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="#38bdf8"/>
                <stop offset="100%" stop-color="#34d399"/>
              </linearGradient>
            </defs>
            <line x1="320" y1="54" x2="320" y2="112" stroke="url(#linkGrad)" stroke-width="2.5" stroke-dasharray="5 4"/>
            <line x1="320" y1="158" x2="170" y2="218" stroke="url(#linkGrad)" stroke-width="2.2"/>
            <line x1="320" y1="158" x2="470" y2="218" stroke="url(#linkGrad)" stroke-width="2.2"/>
            <line x1="170" y1="262" x2="90" y2="295" stroke="rgba(148,163,184,0.45)" stroke-width="1.8"/>
            <line x1="170" y1="262" x2="250" y2="295" stroke="rgba(148,163,184,0.45)" stroke-width="1.8"/>
            <line x1="470" y1="262" x2="395" y2="295" stroke="rgba(148,163,184,0.45)" stroke-width="1.8"/>
            <line x1="470" y1="262" x2="550" y2="295" stroke="rgba(148,163,184,0.45)" stroke-width="1.8"/>

            <g class="noc-node" data-node="isp">
              <rect x="245" y="12" width="150" height="44" rx="12" fill="rgba(56,189,248,0.14)" stroke="rgba(125,211,252,0.5)" stroke-width="1.5"/>
              <text x="320" y="32" text-anchor="middle" fill="#fff" font-size="13" font-weight="700">ISP / Интернет</text>
              <text x="320" y="47" text-anchor="middle" fill="#94a3b8" font-size="10.5">203.0.113.10 • 1 Gbps</text>
            </g>

            <g class="noc-node selected" data-node="router">
              <rect x="225" y="112" width="190" height="48" rx="14" fill="rgba(52,211,153,0.16)" stroke="#34d399" stroke-width="2"/>
              <text x="320" y="133" text-anchor="middle" fill="#fff" font-size="13" font-weight="700">Core Router (NAT/PAT)</text>
              <text x="320" y="149" text-anchor="middle" fill="#a7f3d0" font-size="10.5">Cisco 2911 • 198.51.100.1</text>
            </g>

            <g class="noc-node" data-node="sw1">
              <rect x="85" y="218" width="170" height="46" rx="12" fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.28)" stroke-width="1.5"/>
              <text x="170" y="238" text-anchor="middle" fill="#fff" font-size="12.5" font-weight="700">Switch A1 (VLAN 10)</text>
              <text x="170" y="254" text-anchor="middle" fill="#94a3b8" font-size="10.5">192.168.10.0/24 • ПК-Сынып</text>
            </g>

            <g class="noc-node" data-node="sw2">
              <rect x="385" y="218" width="170" height="46" rx="12" fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.28)" stroke-width="1.5"/>
              <text x="470" y="238" text-anchor="middle" fill="#fff" font-size="12.5" font-weight="700">Switch A2 (VLAN 20)</text>
              <text x="470" y="254" text-anchor="middle" fill="#94a3b8" font-size="10.5">172.16.20.0/24 • Wi-Fi &amp; IoT</text>
            </g>
          </svg>
          <div id="nocInspector" class="noc-card" style="margin-top:12px;">
            <div style="font-weight:700;margin-bottom:8px;color:#38bdf8;" id="nocNodeTitle">Core Router (NAT/PAT)</div>
            <div class="noc-kv"><span>IP мекенжайы</span><b id="nocNodeIp">198.51.100.1 / 192.168.10.1</b></div>
            <div class="noc-kv"><span>Рөлі / Протокол</span><b id="nocNodeRole">DHCP сервер + NAT Overload</b></div>
            <div class="noc-kv"><span>Кідіріс (Ping)</span><b id="nocNodePing" style="color:#34d399;">2 ms • Тұрақты</b></div>
          </div>
        </div>

        <div class="noc-side">
          <div class="noc-card" style="text-align:center;">
            <div style="font-size:12px;color:#94a3b8;font-weight:700;text-transform:uppercase;">Желі тұрақтылығы (SLA)</div>
            <svg viewBox="0 0 180 100" style="width:170px;margin:6px auto 0;display:block;">
              <path d="M 20 88 A 70 70 0 0 1 160 88" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="12" stroke-linecap="round"/>
              <path d="M 20 88 A 70 70 0 0 1 158 80" fill="none" stroke="#38bdf8" stroke-width="12" stroke-linecap="round"/>
              <text x="90" y="76" text-anchor="middle" fill="#ffffff" font-size="24" font-weight="800">99.98%</text>
              <text x="90" y="94" text-anchor="middle" fill="#34d399" font-size="10.5" font-weight="700">ҮЗДІКСІЗ • 30 КҮН</text>
            </svg>
          </div>

          <div class="noc-card">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
              <strong style="font-size:14px;">Port Security қалқаны</strong>
              <span id="nocSecBadge" class="noc-badge-warn">1 бөтен MAC</span>
            </div>
            <p id="nocSecText" style="font-size:12.5px;margin:0 0 10px;">Fa0/14 портында тіркелмеген құрылғы (B4:2E:99:1A:0C) анықталды.</p>
            <button type="button" id="nocQuarantineBtn" style="width:100%;">Портты оқшаулау (Карантин)</button>
          </div>

          <div class="noc-card">
            <strong style="font-size:13.5px;display:block;margin-bottom:6px;">NOC Операциялар таспасы</strong>
            <div id="nocLogList" style="font-size:12px;color:#cbd5e1;display:flex;flex-direction:column;gap:6px;">
              <div>• [OK] Core Router конфигурациясы тексерілді</div>
              <div>• [OK] VLAN 10 / 20 trunk байланысы тұрақты</div>
            </div>
          </div>
        </div>
      </div>
    `;
    main.appendChild(sec);

    const nodes = {
      isp:    { t: 'ISP / Сыртқы интернет шлюзі', ip: '203.0.113.10', role: 'BGP Uplink • Сыртқы HTTP', ping: '9 ms • 1 Gbps' },
      router: { t: 'Core Router (NAT/PAT)', ip: '198.51.100.1 / 192.168.10.1', role: 'DHCP сервер + NAT Overload', ping: '2 ms • Тұрақты' },
      sw1:    { t: 'Switch A1 (VLAN 10 — ПК Сынып)', ip: '192.168.10.2 /24', role: 'Cisco 2960 • 802.1Q Trunk', ping: '1 ms • 12 порт' },
      sw2:    { t: 'Switch A2 (VLAN 20 — Wi-Fi & IoT)', ip: '172.16.20.2 /24', role: 'Cisco 2960 • Port Security', ping: '1 ms • 4 AP' }
    };

    sec.querySelectorAll('.noc-node').forEach(el => {
      el.addEventListener('click', () => {
        sec.querySelectorAll('.noc-node').forEach(n => n.classList.remove('selected'));
        el.classList.add('selected');
        const d = nodes[el.dataset.node];
        document.getElementById('nocNodeTitle').textContent = d.t;
        document.getElementById('nocNodeIp').textContent = d.ip;
        document.getElementById('nocNodeRole').textContent = d.role;
        document.getElementById('nocNodePing').textContent = d.ping;
      });
    });

    function addLog(msg){
      const box = document.getElementById('nocLogList');
      const row = document.createElement('div');
      row.textContent = `• [${new Date().toLocaleTimeString()}] ${msg}`;
      box.prepend(row);
    }

    document.getElementById('nocQuarantineBtn').addEventListener('click', function(){
      document.getElementById('nocSecBadge').className = 'noc-badge-ok';
      document.getElementById('nocSecBadge').textContent = 'Қорғалған';
      document.getElementById('nocSecText').textContent = 'Fa0/14 порты оқшауланды (VLAN 999 Карантин). Бөтен трафик тоқтатылды.';
      this.disabled = true;
      this.textContent = 'Порт оқшауланды ✓';
      addLog('Port Security: Fa0/14 оқшауланды (B4:2E:99:1A:0C)');
    });

    document.getElementById('nocBackupBtn').addEventListener('click', () => {
      addLog('Резерв: running-config.cfg сәтті сақталды (SHA256 OK)');
    });
    document.getElementById('nocAuditBtn').addEventListener('click', () => {
      addLog('Аудит: 16 құрылғы, 18 байланыс тексерілді — ақау жоқ');
    });

    btn.addEventListener('click', () => {
      nav.querySelectorAll('button').forEach(b => { b.setAttribute('aria-pressed', 'false'); b.classList.remove('active'); });
      btn.setAttribute('aria-pressed', 'true');
      btn.classList.add('active');
      main.querySelectorAll('section.panel, [data-panel]').forEach(p => { if(p.id !== 'nocMapPanel') p.hidden = true; });
      sec.hidden = false;
      const h1 = main.querySelector('h1');
      if(h1) h1.textContent = 'NOC Карта';
    });

    nav.querySelectorAll('button').forEach(b => {
      if(b.id === 'nocNavBtn') return;
      b.addEventListener('click', () => {
        btn.setAttribute('aria-pressed', 'false');
        btn.classList.remove('active');
        sec.hidden = true;
      });
    });
  }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initNOC);
  else initNOC();
})();
