'use strict';
const $=id=>document.getElementById(id);
let until=0,stream=null,frameTimer=0,busy=false,pendingFrame=null,paired=false,deadline=0,connected=false;
const video=document.createElement('video'),canvas=document.createElement('canvas');
async function post(path,body){
 const r=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(6500)});
 const data=await r.json();if(!r.ok){const e=new Error(data.error);e.status=r.status;throw e}return data;
}
async function stop(){
 const live=stream;stream=null;clearInterval(frameTimer);
 if(live)live.getTracks().forEach(t=>t.stop());video.srcObject=null;
 $('stop').hidden=true;$('share').hidden=!connected||!until;
 if(live)try{if(pendingFrame)await pendingFrame.catch(()=>{});await post('screen',{jpeg:null})}catch{}
}
function render(){
 const left=connected?Math.max(0,Math.ceil((deadline-performance.now())/1000)):0;
 $('stateText').textContent=!connected?'Сервермен байланыс жоқ':left?'Сеанс ашық':'Кіруге рұқсат күтілуде';
 $('clock').textContent=left?'Қалған уақыт · '+Math.floor(left/60)+' мин '+(left%60)+' с':'';
 $('lesson').hidden=!left;$('shareHint').hidden=!left;$('share').hidden=!left||!!stream;
 if(!left){until=0;$('lessonHolder').replaceChildren();if(stream)stop()}
}
async function beat(){
 try{const s=await post('heartbeat',{});paired=true;connected=true;until=s.until_ts;deadline=performance.now()+1000*(s.until_ts-s.now);
 $('pair').hidden=true;$('station').hidden=false;$('pcName').textContent=s.name;
 const r=s.request; $('askSend').disabled=r?.status==='pending';
 $('askState').textContent=r?r.minutes+' мин · '+({pending:'Әкімші қарап жатыр',approved:'Мақұлданды',denied:'Қабылданбады'}[r.status]):'';render()}
 catch(e){connected=false;if(e.status===401){paired=false;$('pair').hidden=false;$('station').hidden=true}render()}
}
function markPreset(){
 for(const b of $('presets').querySelectorAll('button')){
  b.setAttribute('aria-pressed',String(Number(b.dataset.min)===Number($('askMins').value)));
 }
}
$('presets').onclick=e=>{
 const button=e.target.closest('button[data-min]');
 if(button){$('askMins').value=button.dataset.min;markPreset()}
};
$('askMins').oninput=markPreset;
markPreset();
$('ask').onsubmit=async e=>{
 e.preventDefault();$('askSend').disabled=true;
 try{await post('request-time',{minutes:Number($('askMins').value),note:$('askNote').value});$('askNote').value='';await beat()}
 catch(error){$('askState').textContent=error.message;$('askSend').disabled=false}
};
$('pairForm').onsubmit=async e=>{e.preventDefault();try{await post('pair',{code:$('code').value});$('code').value='';$('notice').textContent='';await beat()}catch(err){$('notice').textContent=err.message}};
$('lesson').onclick=async()=>{
 if($('lessonHolder').firstChild||!until)return;
 try{
  const ticket=await post('lesson-ticket',{});
  if(!until||$('lessonHolder').firstChild)return;
  const f=document.createElement('iframe');f.title='PolyDev Studio';f.setAttribute('sandbox','allow-scripts');
  f.src=ticket.url;$('lessonHolder').append(f);f.scrollIntoView();
 }catch(e){$('notice').textContent=e.message}
};
async function snap(){
 if(!stream||busy||!video.videoWidth)return;
 busy=true;
 try{
 canvas.width=Math.min(800,video.videoWidth);canvas.height=Math.max(1,Math.round(canvas.width*video.videoHeight/video.videoWidth));
 canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
 pendingFrame=post('screen',{jpeg:canvas.toDataURL('image/jpeg',0.55).split(',')[1]});await pendingFrame;
 }catch(e){$('notice').textContent=e.message;stop()}finally{busy=false;pendingFrame=null}
}
$('share').onclick=async()=>{try{
 if(!navigator.mediaDevices?.getDisplayMedia)throw Error('Сенімді HTTPS байланысын және экран бөлісуді қолдайтын браузерді қолдан.');
 stream=await navigator.mediaDevices.getDisplayMedia({video:true,audio:false});stream.getVideoTracks()[0].onended=stop;
 video.srcObject=stream;video.muted=true;await video.play();$('stop').hidden=false;$('share').hidden=true;
 $('notice').textContent='Экранды көрсету қосылды.';frameTimer=setInterval(snap,3000);await snap();
 }catch(e){await stop();$('notice').textContent=e.message}};
$('stop').onclick=async()=>{await stop();$('notice').textContent='Көрсетілім тоқтады.'};
beat();setInterval(()=>{if(paired)beat()},4000);setInterval(render,1000);

function setTheme(dark){
 document.body.classList.toggle('dark',dark);
 $('themeBtn').setAttribute('aria-pressed',String(dark));
}
let savedTheme;
try { savedTheme=localStorage.getItem('nc-theme'); } catch {}
setTheme(savedTheme ? savedTheme==='dark' : matchMedia('(prefers-color-scheme: dark)').matches);
$('themeBtn').onclick=()=>{
 const dark=!document.body.classList.contains('dark');
 setTheme(dark);
 try { localStorage.setItem('nc-theme',dark?'dark':'light'); } catch {}
};
