'use strict';
const $ = id => document.getElementById(id);
const post = (path, body) => netclassRequest(path, body, {timeout: path === 'heartbeat' ? 12000 : 70000});
const video = document.createElement('video');
const canvas = document.createElement('canvas');
let connected = false, paired = false, retryHeartbeat = true, heartbeatPending = false;
let revision = 0, deadline = 0, pendingRequest = false, submitting = false;
let stream = null, choosing = false, frameTimer = 0, pendingFrame = null, stopping = false;
video.muted = true;
video.playsInline = true;

function secondsLeft() {
  return connected ? Math.max(0, Math.ceil((deadline - performance.now()) / 1000)) : 0;
}

function render() {
  const left = secondsLeft();
  $('clock').textContent = connected
    ? String(Math.floor(left / 60)).padStart(2, '0') + ':' + String(left % 60).padStart(2, '0')
    : '—';
  $('stateText').textContent = !connected ? 'Байланыс үзілді' : left ? 'Сеанс ашық' : 'Рұқсат күтілуде';
  $('stateText').dataset.state = connected && left ? 'ok' : 'idle';
  $('askSend').disabled = !connected || pendingRequest || submitting;
  $('lesson').hidden = !left;
  $('share').hidden = !!stream;
  $('share').disabled = !left || choosing || stopping;
  $('stop').hidden = !stream;
  $('shareHint').textContent = stream ? 'Таңдалған экран әкімшіге көрсетіліп тұр.'
    : left ? 'Терезені таңдаңыз. Көрсетілімді кез келген уақытта тоқтата аласыз.'
    : 'Сеанс ашылған соң бөлісетін терезені таңдаңыз.';
  if (!left) {
    $('lessonHolder').replaceChildren();
    if (stream) stopSharing();
  }
}

function showNetwork(net) {
  $('netIP').textContent = net?.ip || 'Дерек жоқ';
  $('netVlan').textContent = net?.vlan ?? 'Анықталмады';
  $('netGateway').textContent = net?.gateway || 'Дерек жоқ';
  $('netDhcp').textContent = net?.dhcp === true ? 'DHCP OK' : net?.dhcp === false ? 'Статикалық IP' : 'Дерек жоқ';
  $('netSource').textContent = net?.source === 'agent' ? 'Дерек көзі — жұмыс орнының агенті.'
    : connected ? 'Жергілікті желі параметрлерін Windows агенті жібереді.' : 'Жаңартылған дерек күтілуде.';
}

async function beat() {
  const current = ++revision;
  heartbeatPending = true;
  try {
    const data = await post('heartbeat', {});
    if (current !== revision) return;
    if (typeof data.name !== 'string' || !Number.isFinite(data.now) || !Number.isFinite(data.until_ts)) {
      throw new Error('Терминал деректері толық келмеді.');
    }
    paired = connected = retryHeartbeat = true;
    deadline = performance.now() + 1000 * (data.until_ts - data.now);
    $('pair').hidden = true;
    $('station').hidden = false;
    $('pcName').textContent = data.name;
    const r = data.request;
    pendingRequest = r?.status === 'pending';
    const labels = {pending:'Әкімші қарап жатыр', approved:'Мақұлданды', denied:'Қабылданбады'};
    $('askState').textContent = r ? r.minutes + ' мин · ' + (labels[r.status] || 'Күйі белгісіз') : '';
    if ($('notice').dataset.heartbeat) {
      $('notice').textContent = '';
      delete $('notice').dataset.heartbeat;
    }
    showNetwork(data.network);
  } catch (error) {
    if (current !== revision) return;
    connected = false;
    if (error.status === 401) {
      if (paired) $('notice').textContent = 'Тіркеу мерзімі аяқталды. Кодты қайта енгізіңіз.';
      paired = retryHeartbeat = false;
      $('pair').hidden = false;
      $('station').hidden = true;
    } else {
      $('notice').dataset.heartbeat = '1';
      $('notice').textContent = error.message + ' Байланыс қайта тексеріледі.';
    }
    showNetwork(null);
  } finally {
    if (current === revision) {
      heartbeatPending = false;
      render();
    }
  }
}

function markPreset() {
  for (const button of $('presets').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(Number(button.dataset.min) === Number($('askMins').value)));
  }
}
$('presets').onclick = event => {
  const button = event.target.closest('button[data-min]');
  if (button) { $('askMins').value = button.dataset.min; markPreset(); }
};
$('askMins').oninput = markPreset;
markPreset();

$('ask').onsubmit = async event => {
  event.preventDefault();
  if (submitting || !connected || pendingRequest) return;
  submitting = true;
  render();
  try {
    await post('request-time', {minutes:Number($('askMins').value), note:$('askNote').value});
    $('askNote').value = '';
    await beat();
  } catch (e) { $('askState').textContent = e.message; }
  finally { submitting = false; render(); }
};
$('pairForm').onsubmit = async event => {
  event.preventDefault();
  const button = $('pairForm').querySelector('button');
  button.disabled = true;
  try {
    await post('pair', {code:$('code').value.trim()});
    $('code').value = $('notice').textContent = '';
    retryHeartbeat = true;
    await beat();
  } catch (e) { $('notice').textContent = e.message; }
  finally { button.disabled = false; }
};
$('lesson').onclick = async () => {
  if ($('lessonHolder').firstChild || !secondsLeft()) return;
  try {
    const ticket = await post('lesson-ticket', {});
    if (!secondsLeft() || $('lessonHolder').firstChild) return;
    const frame = document.createElement('iframe');
    frame.title = 'PolyDev Studio';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.src = ticket.url;
    $('lessonHolder').append(frame);
    frame.scrollIntoView();
  } catch (e) { $('notice').textContent = e.message; }
};

async function stopSharing() {
  const live = stream;
  if (!live) return;
  stream = null;
  stopping = true;
  clearInterval(frameTimer);
  live.getTracks().forEach(track => track.stop());
  video.srcObject = null;
  render();
  try {
    if (pendingFrame) await pendingFrame.catch(() => {});
    await post('screen', {jpeg:null});
  } catch { /* The server also expires frames after ten seconds. */ }
  finally { stopping = false; render(); }
}
async function snap() {
  if (!stream || pendingFrame || !video.videoWidth || !secondsLeft()) return;
  try {
    canvas.width = Math.min(800, video.videoWidth);
    canvas.height = Math.max(1, Math.round(canvas.width * video.videoHeight / video.videoWidth));
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    pendingFrame = post('screen', {jpeg:canvas.toDataURL('image/jpeg', 0.55).split(',')[1]});
    await pendingFrame;
  } catch (e) { $('notice').textContent = e.message; void stopSharing(); }
  finally { pendingFrame = null; }
}
$('share').onclick = async () => {
  if (choosing || stream || stopping || !secondsLeft()) return;
  choosing = true;
  render();
  try {
    if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('Экранды бөлісу үшін HTTPS және оны қолдайтын браузер қажет.');
    const selection = await navigator.mediaDevices.getDisplayMedia({video:true, audio:false});
    if (!secondsLeft()) { selection.getTracks().forEach(t => t.stop()); return; }
    stream = selection;
    stream.getVideoTracks()[0].onended = () => void stopSharing();
    video.srcObject = stream;
    await video.play();
    if (stream === selection) {
      frameTimer = setInterval(snap, 3000);
      void snap();
    }
  } catch (e) {
    await stopSharing();
    $('notice').textContent = e.name === 'NotAllowedError' ? 'Экранды бөлісуге рұқсат берілмеді.' : e.message;
  } finally { choosing = false; render(); }
};
$('stop').onclick = () => void stopSharing();

function setTheme(dark) {
  document.body.classList.toggle('dark', dark);
  $('themeBtn').setAttribute('aria-pressed', String(dark));
}
let savedTheme;
try { savedTheme = localStorage.getItem('nc-theme'); } catch {}
setTheme(savedTheme ? savedTheme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches);
$('themeBtn').onclick = () => {
  const dark = !document.body.classList.contains('dark');
  setTheme(dark);
  try { localStorage.setItem('nc-theme', dark ? 'dark' : 'light'); } catch {}
};
beat();
setInterval(() => { if (retryHeartbeat && !heartbeatPending) beat(); }, 4000);
setInterval(render, 1000);
