/* レシピ帳 — iPhoneのホーム画面で使うアプリ本体
 * データの流れ：
 *   画面 ⇄ 携帯の中の控え（IndexedDB） ⇄ Googleのプログラム（スプレッドシート・ドライブ）
 *   変更はまず携帯の中に保存し、「送信待ち」に積んでから順番にGoogleへ送る。電波がなければ後で送る。
 */
(() => {
'use strict';

/* =========================================================
 * 小物
 * ========================================================= */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const svg = p => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;
const ic = {
  back: svg('<path d="M15 18l-6-6 6-6"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  minus: svg('<path d="M5 12h14"/>'),
  star: svg('<path d="M12 3l2.8 5.9 6.2.7-4.6 4.3 1.3 6.1L12 16.9 6.3 20l1.3-6.1L3 9.6l6.2-.7z"/>'),
  ext: svg('<path d="M14 4h6v6M20 4l-9 9M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>'),
  play: svg('<path d="M8 5l11 7-11 7z"/>'),
  timer: svg('<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9 2h6"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>'),
  edit: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/>'),
  camera: svg('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>'),
  plate: svg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4.5"/>'),
  next: svg('<path d="M9 6l6 6-6 6"/>'),
  paste: svg('<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4h6v3H9z"/>'),
  up: svg('<path d="M6 15l6-6 6 6"/>'),
  down: svg('<path d="M6 9l6 6 6-6"/>'),
};
const CATS = ['主菜','副菜','汁物','ご飯・麺','前菜','デザート','その他'];
const isStandalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;

function nowStr(){
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function loadJSON(k){ try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
function saveJSON(k, v){ try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

let toastTimer = null;
function toast(text){
  const el = $('#toast'); el.textContent = text; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

/* =========================================================
 * 携帯の中の保存場所（IndexedDB）。使えない環境ではメモリだけで動く。
 * ========================================================= */
const DB = (() => {
  const mem = { kv: new Map(), photos: new Map() };
  let dbp = null;
  function open(){
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      try {
        const rq = indexedDB.open('recipe-app', 1);
        rq.onupgradeneeded = () => { const db = rq.result; db.createObjectStore('kv'); db.createObjectStore('photos'); };
        rq.onsuccess = () => res(rq.result);
        rq.onerror = () => rej(rq.error);
      } catch (e) { rej(e); }
    }).catch(() => null);
    return dbp;
  }
  async function get(st, k){
    const db = await open();
    if (!db) return mem[st].get(k);
    return new Promise(res => {
      try {
        const rq = db.transaction(st, 'readonly').objectStore(st).get(k);
        rq.onsuccess = () => res(rq.result !== undefined ? rq.result : mem[st].get(k));
        rq.onerror = () => res(mem[st].get(k));
      } catch (e) { res(mem[st].get(k)); }
    });
  }
  async function write(st, fn, fallback){
    const db = await open();
    if (!db){ fallback(mem[st]); return; }
    return new Promise(res => {
      try {
        const t = db.transaction(st, 'readwrite'); fn(t.objectStore(st));
        t.oncomplete = () => res();
        t.onerror = t.onabort = () => { fallback(mem[st]); res(); };
      } catch (e) { fallback(mem[st]); res(); }
    });
  }
  return {
    get,
    put: (st, k, v) => write(st, s => s.put(v, k), m => m.set(k, v)),
    del: (st, k) => write(st, s => s.delete(k), m => m.delete(k)),
  };
})();

/* =========================================================
 * 状態
 * ========================================================= */
let config = loadJSON('recipe-config');               // {u: GoogleのURL, k: 合言葉}
const prefs = Object.assign({ font: 16, gram: false, list: 'photo' }, loadJSON('recipe-prefs') || {});
let recipes = [];
let queue = [];
let sheetUrl = '';
const sync = { state: 'idle', last: 0, error: '' };
const state = {
  view: 'list', q: '', filter: 'all', id: null, step: 0, tab: 'url',
  servings: {}, checked: {}, editId: null, connectCode: '',
};
const form = { photoBlob: null, photoRemote: null, keepPid: '', src: null };

function savePrefs(){ saveJSON('recipe-prefs', prefs); }
function applyFont(){ document.documentElement.style.setProperty('--fs', prefs.font + 'px'); }
applyFont();
const byId = id => recipes.find(r => r.id === id);
const saveRecipes = () => DB.put('kv', 'recipes', recipes);
const saveQueue = () => DB.put('kv', 'queue', queue);

/* =========================================================
 * 数・分量
 * ========================================================= */
const toHalf = s => String(s).replace(/[０-９．／]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
  .replace(/½/g,'1/2').replace(/⅓/g,'1/3').replace(/⅔/g,'2/3').replace(/¼/g,'1/4').replace(/¾/g,'3/4');
const NUM = '(\\d+)\\s*と\\s*(\\d+)\\s*/\\s*(\\d+)|(\\d+)\\s*/\\s*(\\d+)|(\\d+(?:\\.\\d+)?)';
const numVal = (a,b,c,d,e,f) => a !== undefined ? +a + b / c : d !== undefined ? d / e : +f;
const gcd = (a,b) => b ? gcd(b, a % b) : a;
function fmtMetric(v){ const r = v >= 100 ? Math.round(v / 5) * 5 : v >= 10 ? Math.round(v) : Math.round(v * 10) / 10; return String(r); }
function fmtFrac(v){
  if (v >= 10) return String(Math.round(v));
  const dens = v < 0.25 ? [8] : [1,2,4,3];
  let best = null;
  for (const d of dens){ const n = Math.round(v * d); if (n === 0) continue; const err = Math.abs(v - n / d); if (!best || err < best.err - 0.01) best = {n, d, err}; }
  if (!best) best = {n:1, d:8};
  const whole = Math.floor(best.n / best.d); let rem = best.n % best.d, den = best.d;
  if (rem){ const g = gcd(rem, den); rem /= g; den /= g; }
  if (!rem) return String(whole);
  return whole ? `${whole}と${rem}/${den}` : `${rem}/${den}`;
}
function scaleAmount(amt, factor){
  if (!amt || factor === 1) return amt;
  const s = toHalf(amt);
  return s.replace(new RegExp(NUM, 'g'), (m, a, b, c, d, e, f, off, str) => {
    const after = str.slice(off + m.length);
    if (/^\s*(W|ワット|℃|度)/.test(after)) return m;
    const v = numVal(a,b,c,d,e,f) * factor;
    return /^\s*(g|ｇ|kg|ml|mL|ML|cc|l\b|L\b|グラム|cm)/.test(after) ? fmtMetric(v) : fmtFrac(v);
  });
}
const GPT = [['顆粒だし',9],['鶏がらスープの素',9],['コンソメ',9],['グラニュー糖',12],['砂糖',9],['醤油',18],['しょうゆ',18],['みりん',18],['味噌',18],['みそ',18],['ごま油',12],['オリーブオイル',12],['サラダ油',12],['すりごま',6],['いりごま',9],['ごま',9],['バター',12],['マヨネーズ',12],['ケチャップ',15],['ソース',18],['薄力粉',9],['小麦粉',9],['片栗粉',9],['はちみつ',21],['牛乳',15],['生クリーム',15],['めんつゆ',18],['ビネガー',15],['酢',15],['ワイン',15],['酒',15],['だし',15],['水',15],['油',12],['塩',18]];
function gPerTbsp(name){ if (/こしょう/.test(name)) return 0; const hit = GPT.find(([k]) => name.includes(k)); return hit ? hit[1] : 0; }
function convText(name, amt){
  if (!amt) return '';
  const s = toHalf(amt);
  const sp = s.match(new RegExp('(大さじ|小さじ)\\s*(?:' + NUM + ')'));
  if (sp){
    const g = gPerTbsp(name); if (!g) return '';
    const v = numVal(sp[2],sp[3],sp[4],sp[5],sp[6],sp[7]);
    return `約${fmtMetric((sp[1] === '大さじ' ? v : v / 3) * g)}g`;
  }
  const mm = s.match(new RegExp('^(?:約)?\\s*(?:' + NUM + ')\\s*(g|ml|mL|cc)\\s*$'));
  if (mm){
    const v = numVal(mm[1],mm[2],mm[3],mm[4],mm[5],mm[6]);
    let tbsp;
    if (mm[7] === 'g'){ const g = gPerTbsp(name); if (!g || v > 80) return ''; tbsp = v / g; }
    else { if (v > 90) return `カップ約${fmtFrac(v / 200)}`; tbsp = v / 15; }
    return tbsp < 1 ? `小さじ約${fmtFrac(tbsp * 3)}` : `大さじ約${fmtFrac(tbsp)}`;
  }
  return '';
}

/* =========================================================
 * 文章の振り分け（Instagram・YouTubeの説明文、写真からコピーした文章）
 * ========================================================= */
// 分量の書き方をそろえる：「大 2」「おおさじ2」→「大さじ2」、「大さじ：１．５」→「大さじ1.5」、
// 「大さじ1 1/2」→「大さじ1と1/2」。「小1個」「大1枚」のように大きさを表す大・小はそのまま
function tidySpoons(s){
  s = toHalf(s).replace(/．/g, '.')
    .replace(/おおさじ|大匙|大スプーン|tbsp\.?/gi, '大さじ').replace(/こさじ|小匙|小スプーン|ティースプーン|tsp\.?/gi, '小さじ')
    .replace(/(大さじ|小さじ)\s*[:：]?\s*半分?(?!\d)/g, '$11/2');
  s = s.replace(/(大|小)(さじ)?[ 　]*[:：]?[ 　]*(?=\d)/g, (m, k, sj, off, str) => {
    if (sj) return k + 'さじ';
    if (/[ぁ-んァ-ヶー一-龠々a-zA-Zａ-ｚＡ-Ｚ]/.test(str[off - 1] || '')) return m;
    const rest = str.slice(off + m.length), n = rest.match(/^\d+(?:\.\d+)?(?:\s*と?\s*\d+\/\d+)?/)[0];
    return /^\s*[個本枚株玉尾切片房束袋缶丁合粒]/.test(rest.slice(n.length)) ? m : k + 'さじ';
  });
  return s.replace(/(さじ|カップ)(\d+)[ 　]+(\d+\/\d+)/g, '$1$2と$3');
}
function normAmt(a){
  return tidySpoons(String(a || '')).replace(/[Ａ-Ｚａ-ｚ（）～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/㏄|cc/gi, 'cc').replace(/ml/gi, 'ml').replace(/[ 　]+/g, ' ').trim();
}
// 材料の見出し（「【A】」「【下味】」）かどうか
const isIngHead = x => !x.amt && /^【[^】]+】$/.test(x.name);
function splitIng(line){
  // ☆★◎ は「☆の材料を合わせる」のような目印なので残す
  let s = tidySpoons(line).replace(/^[\s・●○◯\-*•▪◆◇■□※>＞]+/, '').trim();
  if (!s) return null;
  // 見出しだけの行：「A」「(A)」「＜合わせ調味料＞」→「【A】」
  let m = s.match(/^[【\[［〈<＜(（]\s*([^】\]］〉>＞)）\d]{1,15}?)\s*[】\]］〉>＞)）]$/) || s.match(/^([A-DＡ-Ｄ])$/);
  if (m) return {name:`【${m[1].trim()}】`, amt:''};
  // 頭の目印：「A 醤油」「(A)醤油」「【A】醤油」→「【A】醤油」
  let mark = '';
  m = s.match(/^[【\[［(（<＜]\s*([A-DＡ-Ｄ])\s*[】\]］)）>＞]\s*/) || s.match(/^([A-DＡ-Ｄ])[\s:：]+(?=\S)/);
  if (m){ mark = `【${m[1]}】`; s = s.slice(m[0].length); }
  const x = splitRest(s);
  return x && {name: mark + x.name, amt: normAmt(x.amt)};
}
function splitRest(s){
  if (!s) return null;
  let m = s.match(/^(.+?)\s*(?:…+|\.{2,}|・{2,}|:|：|\t|\s{2,}|　|｜)\s*(.+)$/);
  if (m) return {name:m[1].trim(), amt:m[2].trim()};
  m = s.match(/^(.+?)\s*((?:大さじ|小さじ|カップ|約|各)\s*\d.*|(?:大|中|小)\s*\d.*|\d.*|(?:ごく)?少[々量].*|適量.*|適宜.*|ひとつまみ.*|お好み.*|ひとかけ.*)$/);
  if (m && m[1].trim()) return {name:m[1].trim(), amt:m[2].trim()};
  return {name:s, amt:''};
}
function cleanTitle(s){
  return s.replace(/[＼\\][^／/]*[／/]/g, '').replace(/[\p{Extended_Pictographic}️‍]/gu, '')
    .replace(/[【】\[\]]/g, ' ').replace(/\s+/g, ' ').trim();
}
function guessCat(t){
  if (/汁|スープ|ポタージュ|soup/i.test(t)) return '汁物';
  if (/パスタ|丼|ご飯|ごはん|麺|うどん|そば|チャーハン|炒飯|リゾット|ピラフ|rice|noodle/i.test(t)) return 'ご飯・麺';
  if (/ケーキ|プリン|クッキー|デザート|ゼリー|タルト|アイス|dessert|sweets/i.test(t)) return 'デザート';
  if (/和え|サラダ|ナムル|おひたし|無限|漬け|きんぴら|side dish/i.test(t)) return '副菜';
  if (/マリネ|カルパッチョ|ブルスケッタ|テリーヌ|前菜|appetizer/i.test(t)) return '前菜';
  return '主菜';
}
function parseText(raw){
  const lines = raw.replace(/\r/g, '').split('\n').map(l => toHalf(l).trim());
  let title = '', serv = null, mode = null, numbered = false;
  const ing = [], steps = [];
  const HEAD = '^[\\s【\\[［<＜■●◆□◇〈《(（]*';
  for (const line of lines){
    if (!line || /^#/.test(line)) continue;
    const sm = line.match(/(\d+)\s*(人分|人前|名分)/);
    if (new RegExp(HEAD + '(材料|ingredients)', 'i').test(line) && line.length <= 24){ mode = 'ing'; if (sm) serv = +sm[1]; continue; }
    if (new RegExp(HEAD + '(作り方|つくり方|手順|how to)', 'i').test(line) && line.length <= 24){ mode = 'step'; continue; }
    if (/^(ポイント|コツ|memo|メモ|※)/i.test(line)){ mode = 'skip'; continue; }
    if (sm && !serv && line.length <= 14 && mode !== 'step'){ serv = +sm[1]; continue; }
    if (mode === 'ing'){ const x = splitIng(line); if (x) ing.push(x); continue; }
    if (mode === 'step'){
      const nm = line.match(/^(?:step\s*)?(?:[①-⑳]|\d+\s*[.、)）:]|\(\d+\)|（\d+）|\d+\s+)\s*(.*)$/i);
      if (nm){ numbered = true; steps.push(nm[1]); }
      else if (numbered && steps.length) steps[steps.length - 1] += line;
      else steps.push(line);
      continue;
    }
    if (mode === 'skip') continue;
    if (!title) title = cleanTitle(line);
  }
  return {title, servings: serv || 0, ing, steps: steps.map(s => s.trim()).filter(Boolean), cat: guessCat(title)};
}
function detectSrc(url){
  if (!url) return null;
  const u = url.toLowerCase();
  if (/youtube\.com|youtu\.be/.test(u)) return {type:'youtube', label:'YouTube', url};
  if (/instagram\.com/.test(u)) return {type:'instagram', label:'Instagram', url};
  if (/tiktok\.com/.test(u)) return {type:'tiktok', label:'TikTok', url};
  if (/delishkitchen/.test(u)) return {type:'site', label:'デリッシュキッチン', url};
  if (/kurashiru/.test(u)) return {type:'site', label:'クラシル', url};
  if (/cookpad/.test(u)) return {type:'site', label:'クックパッド', url};
  let host = 'Webサイト'; try { host = new URL(url).hostname.replace(/^www\./, ''); } catch (e) {}
  return {type:'site', label:host, url};
}

/* =========================================================
 * Googleとのやり取り
 * ========================================================= */
async function api(action, data){
  if (!config) throw Object.assign(new Error('まだGoogleとつながっていません'), { server: true });
  let res;
  try {
    res = await fetch(config.u, { method: 'POST', body: JSON.stringify(Object.assign({ key: config.k, action }, data || {})) });
  } catch (e) {
    throw Object.assign(new Error('電波が届いていないようです'), { offline: true });
  }
  if (!res.ok) throw Object.assign(new Error(`Googleとの通信に失敗しました（${res.status}）`), { offline: true });
  let j;
  try { j = await res.json(); } catch (e) { throw Object.assign(new Error('Googleからの返事を読めませんでした'), { server: true }); }
  if (!j.ok) throw Object.assign(new Error(j.error || 'うまくいきませんでした'), { server: true, auth: !!j.auth });
  return j;
}

function setSync(st, err){ sync.state = st; sync.error = err || ''; updSyncUI(); }
function syncText(){
  if (!config) return '';
  if (queue.length) return sync.state === 'offline' ? `オフライン・送信待ち${queue.length}件` : `送信中（${queue.length}件）`;
  if (sync.state === 'loading') return '読み込み中…';
  if (sync.state === 'offline') return 'オフライン';
  if (sync.state === 'error') return '同期できていません';
  return sync.last ? '同期済み' : '';
}
function updSyncUI(){
  const el = $('#syncLine');
  if (el){ el.textContent = `${recipes.length}件${syncText() ? ' ・ ' + syncText() : ''}`; el.classList.toggle('warn', sync.state === 'error'); }
  const p = $('#syncInfo'); if (p) p.innerHTML = syncInfoHTML();
}

const stripLocal = rec => {
  const o = Object.assign({}, rec); delete o._remote;
  if (/^local-/.test(o.photoId || '')) o.photoId = '';
  return o;
};

let flushing = false;
async function flush(){
  if (flushing || !config || !queue.length) return;
  flushing = true; setSync('sending');
  try {
    while (queue.length){
      const op = queue[0];
      try {
        if (op.op === 'save'){
          // 前の送信で写真がGoogleに入っていれば、その写真を引き継ぐ（消さないように）
          const cur = byId(op.rec.id);
          if (cur && !op.photo && !op.photoUrl && !op.rec.photoId && cur.photoId && !/^local-/.test(cur.photoId)) op.rec.photoId = cur.photoId;
          const j = await api('save', { recipe: stripLocal(op.rec), photo: op.photo || null, photoUrl: op.photoUrl || null });
          await applySaved(op.rec.id, j.recipe, op.rec.photoId);
        } else if (op.op === 'delete'){
          await api('delete', { id: op.id });
        }
      } catch (e) {
        if (e.offline) throw e;
        if (e.auth) throw e;
        // 内容の問題で送れない変更は、止まらないように外して知らせる
        toast(`「${(op.rec && op.rec.title) || 'レシピ'}」を保存できませんでした：${e.message}`);
      }
      queue.shift(); await saveQueue();
    }
    sync.last = Date.now(); setSync('ok');
  } catch (e) {
    setSync(e.offline ? 'offline' : 'error', e.message);
    if (e.auth) toast('Googleとの接続が切れています。設定からつなぎ直してください');
  } finally {
    flushing = false; updSyncUI();
  }
}

async function applySaved(localId, srv, sentPid){
  const rec = byId(localId);
  if (!rec || !srv) return;
  rec.created = srv.created; rec.updated = srv.updated;
  // 送った後にまた写真を変えていたら、新しい方を残す
  if ((rec.photoId || '') !== (sentPid || '') && !rec._remote){ await saveRecipes(); return; }
  const oldPid = rec.photoId || '';
  rec.photoId = srv.photoId || '';
  delete rec._remote;
  if (/^local-/.test(oldPid) && rec.photoId){
    const blob = await DB.get('photos', oldPid);
    if (blob){ await DB.put('photos', rec.photoId, blob); await DB.del('photos', oldPid); }
    if (photoUrls.has(oldPid)) photoUrls.set(rec.photoId, photoUrls.get(oldPid));
    queue.forEach(op => { if (op.op === 'save' && op.rec.id === localId && op.rec.photoId === oldPid) op.rec.photoId = rec.photoId; });
  }
  await saveRecipes();
}

function enqueueSave(rec, extra){
  const i = queue.findIndex((op, k) => k > 0 && op.op === 'save' && op.rec.id === rec.id);
  const op = Object.assign({ op: 'save', rec: JSON.parse(JSON.stringify(rec)) }, extra || {});
  if (i > 0){ op.photo = op.photo || queue[i].photo; op.photoUrl = op.photoUrl || queue[i].photoUrl; queue.splice(i, 1); }
  queue.push(op);
  saveQueue(); updSyncUI(); flush();
}
function enqueueDelete(id){
  queue = queue.filter((op, k) => k === 0 || !(op.op === 'save' && op.rec.id === id));
  queue.push({ op: 'delete', id });
  saveQueue(); updSyncUI(); flush();
}

let lastPull = 0;
async function pull(force){
  if (!config) return;
  if (!force && Date.now() - lastPull < 20000) return;
  lastPull = Date.now();
  if (!recipes.length) setSync('loading');
  try {
    const j = await api('list');
    sheetUrl = j.sheetUrl || sheetUrl; saveJSON('recipe-sheet', sheetUrl);
    let list = j.recipes || [];
    // まだ送れていない変更を上にかぶせる
    for (const op of queue){
      if (op.op === 'save'){ const i = list.findIndex(x => x.id === op.rec.id); if (i >= 0) list[i] = op.rec; else list.push(op.rec); }
      else list = list.filter(x => x.id !== op.id);
    }
    // 取り込み直後の仮の写真URLは残す
    for (const r of list){ const old = byId(r.id); if (old && old._remote && !r.photoId) r._remote = old._remote; }
    const before = JSON.stringify(recipes);
    recipes = list;
    const changed = JSON.stringify(recipes) !== before;
    if (changed) await saveRecipes();
    sync.last = Date.now(); setSync(queue.length ? 'sending' : 'ok');
    if (changed || state.view === 'list') softRerender();
    flush();
  } catch (e) {
    setSync(e.offline ? 'offline' : 'error', e.message);
    if (e.auth) toast('Googleとの接続が切れています。設定からつなぎ直してください');
  }
}
function softRerender(){
  if (state.view === 'list'){ const l = $('#list'); if (l){ l.innerHTML = listItemsHTML(); $('#chips').innerHTML = chipsHTML(); hydratePhotos(l); } }
  else if (state.view === 'detail'){ if (!byId(state.id)) go('list'); else render(true); }
  updSyncUI();
}

/* =========================================================
 * 写真（携帯の中に小さくして保存。なければGoogleから取ってくる）
 * ========================================================= */
const photoUrls = new Map();
const photoLoading = new Map();
const photoFailed = new Set();
function resizeToBlob(src, max = 1000, q = 0.82){
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const sc = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * sc)); c.height = Math.max(1, Math.round(img.naturalHeight * sc));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      c.toBlob(b => b ? res(b) : rej(new Error('写真を小さくできませんでした')), 'image/jpeg', q);
    };
    img.onerror = () => rej(new Error('この写真は読み込めませんでした'));
    img.src = src;
  });
}
const blobToDataURL = blob => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob); });

function photoURL(pid){
  if (!pid) return Promise.resolve(null);
  if (photoUrls.has(pid)) return Promise.resolve(photoUrls.get(pid));
  if (photoLoading.has(pid)) return photoLoading.get(pid);
  const p = (async () => {
    let blob = await DB.get('photos', pid);
    if (!blob && !/^local-/.test(pid) && config && !photoFailed.has(pid)){
      try {
        const j = await api('photo', { id: pid });
        blob = await resizeToBlob(`data:${j.photo.type};base64,${j.photo.data}`);
        await DB.put('photos', pid, blob);
      } catch (e) { photoFailed.add(pid); blob = null; }
    }
    if (!blob) return null;
    const u = URL.createObjectURL(blob); photoUrls.set(pid, u); return u;
  })().finally(() => photoLoading.delete(pid));
  photoLoading.set(pid, p);
  return p;
}
function hydratePhotos(root){
  (root || document).querySelectorAll('[data-pid]').forEach(el => {
    const pid = el.dataset.pid;
    photoURL(pid).then(u => { if (u && el.isConnected && el.dataset.pid === pid){ el.innerHTML = `<img class="pic" src="${u}" alt="">`; el.removeAttribute('data-pid'); } });
  });
}
function photoBox(r){
  const empty = `<div class="noph" role="img" aria-label="写真なし">${ic.plate}</div>`;
  if (r.photoId){
    const u = photoUrls.get(r.photoId);
    return u ? `<img class="pic" src="${u}" alt="${esc(r.title)}の完成写真">` : `<div class="slot" data-pid="${esc(r.photoId)}">${empty}</div>`;
  }
  if (r._remote) return `<img class="pic" src="${esc(r._remote)}" alt="${esc(r.title)}の完成写真" referrerpolicy="no-referrer">`;
  return empty;
}

/* =========================================================
 * 一覧
 * ========================================================= */
const norm = s => String(s).replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60)).toLowerCase().replace(/\s+/g, '');
function sorted(list){ return list.slice().sort((a, b) => String(b.updated || '9').localeCompare(String(a.updated || '9'))); }
function filtered(){
  const q = norm(state.q);
  return sorted(recipes).map(r => {
    if (state.filter === 'fav' && !r.fav) return null;
    if (state.filter === 'wine' && !r.wine) return null;
    if (CATS.includes(state.filter) && r.cat !== state.filter) return null;
    if (!q) return {r};
    if (norm(r.title).includes(q) || (r.tags || []).some(t => norm(t).includes(q))) return {r};
    const hit = (r.ing || []).find(i => norm(i.name).includes(q));
    return hit ? {r, hit: hit.name} : null;
  }).filter(Boolean);
}
function chipsHTML(){
  const n = f => recipes.filter(f).length;
  const list = [['all','すべて',recipes.length],['fav','お気に入り',n(r => r.fav)],['wine','ワイン会',n(r => r.wine)],
    ...CATS.map(c => [c, c, n(r => r.cat === c)]).filter(x => x[2] > 0 || state.filter === x[0])];
  return list.map(([k, label, cnt]) => `<button class="chip" data-filter="${esc(k)}" aria-pressed="${state.filter === k}">${esc(label)}<span class="n">${cnt}</span></button>`).join('');
}
function tileHTML({r, hit}, showCat){
  return `<button class="tile" data-open="${esc(r.id)}">
    <div class="tile-ph">${photoBox(r)}${r.fav ? '<span class="fav-dot" aria-label="お気に入り">★</span>' : ''}</div>
    <div class="tx"><b>${esc(r.title)}</b>
      <small>${showCat ? esc(r.cat) + ' ・ ' : ''}${esc(r.time || '—')}${r.wine ? ' ・ <em>ワイン会</em>' : ''}</small>
      ${hit ? `<small class="hit">材料：${esc(hit)}</small>` : ''}</div>
  </button>`;
}
// 文字だけの一覧の1行
function rowHTML({r, hit}, showCat){
  const sub = [showCat ? esc(r.cat) : '', esc(r.time || ''), r.wine ? '<em>ワイン会</em>' : ''].filter(Boolean).join(' ・ ');
  return `<button class="row" data-open="${esc(r.id)}">
    <span class="tx"><b>${esc(r.title)}</b>${hit ? `<small class="hit">材料：${esc(hit)}</small>` : ''}</span>
    ${sub ? `<small class="row-sub">${sub}</small>` : ''}${r.fav ? '<span class="row-fav" role="img" aria-label="お気に入り">★</span>' : ''}
  </button>`;
}
const groupHTML = (items, showCat) => prefs.list === 'text'
  ? `<div class="grp rows">${items.map(x => rowHTML(x, showCat)).join('')}</div>`
  : `<div class="grid">${items.map(x => tileHTML(x, showCat)).join('')}</div>`;
function listItemsHTML(){
  if (!recipes.length){
    return sync.state === 'loading'
      ? `<p class="empty">レシピを読み込んでいます…</p>`
      : `<p class="empty">まだレシピがありません。<br>下の「レシピを追加」から、URLを貼るか文章を貼って登録してください。</p>`;
  }
  const items = filtered();
  if (!items.length) return `<p class="empty">見つかりませんでした。<br>言葉を短くするか、絞り込みを「すべて」に戻してください。</p>`;
  if (state.filter === 'all' && !state.q.trim()){
    return CATS.map(c => {
      const g = items.filter(x => (CATS.includes(x.r.cat) ? x.r.cat : 'その他') === c);
      return g.length ? `<h2 class="cat-h">${esc(c)}</h2>${groupHTML(g, false)}` : '';
    }).join('');
  }
  return `<div style="margin-top:8px">${groupHTML(items, true)}</div>`;
}
function viewList(){
  return `
  <header class="top"><div><p class="eyebrow">EIN'S KITCHEN</p><h1>レシピ帳</h1></div><div class="top-r"><span class="count" id="syncLine"></span>
    <div class="lsw" role="group" aria-label="一覧の見せ方">${[['photo','写真'],['text','文字']].map(([k, l]) => `<button data-listmode="${k}" aria-pressed="${prefs.list === k}">${l}</button>`).join('')}</div></div></header>
  <label class="search">${ic.search}<input id="q" type="search" placeholder="料理名・材料で探す（例：鶏もも）" value="${esc(state.q)}" aria-label="レシピを探す" autocomplete="off"></label>
  <div class="chips" id="chips">${chipsHTML()}</div>
  <div id="list">${listItemsHTML()}</div>`;
}
const barList = () => `<button class="btn sq" data-settings aria-label="設定・文字の大きさ"><span class="aa">Aa</span></button>
  <button class="btn primary grow" data-add>${ic.plus}レシピを追加</button>`;

/* =========================================================
 * レシピ画面・料理モード
 * ========================================================= */
const curServ = r => state.servings[r.id] || r.servings || 2;
const checks = r => state.checked[r.id] || (state.checked[r.id] = []);
function ingHTML(r, idPrefix){
  if (!r.ing || !r.ing.length) return `<p class="ing-empty">材料が入っていません。右上の編集から足せます。</p>`;
  const base = r.servings || 2, cur = curServ(r), f = cur / base, ck = checks(r);
  return r.ing.map((x, i) => {
    if (isIngHead(x)) return `<p class="ing-h">${esc(x.name)}</p>`;
    const amt = scaleAmount(normAmt(x.amt), f);
    const conv = prefs.gram ? convText(x.name, amt) : '';
    return `<label class="ing${ck[i] ? ' on' : ''}" for="${idPrefix}-${i}">
      <input type="checkbox" id="${idPrefix}-${i}" data-ck="${i}"${ck[i] ? ' checked' : ''}><span class="box"></span>
      <span class="nm">${esc(x.name)}</span>
      <span class="amt${f !== 1 && /\d/.test(toHalf(x.amt || '')) ? ' chg' : ''}">${esc(amt || '')}${conv ? `<span class="conv">${esc(conv)}</span>` : ''}</span>
    </label>`;
  }).join('');
}
function stepText(r, text, n){
  return esc(toHalf(text)).replace(/(\d+)\s*時間\s*(?:(\d+)\s*分)?|(\d+)(?:\s*[〜~～\-]\s*(\d+))?\s*(分|秒)/g, (m, h1, h2, a, b, u) => {
    const sec = h1 ? h1 * 3600 + (h2 ? h2 * 60 : 0) : (u === '分' ? +(b || a) * 60 : +(b || a));
    if (!sec || sec > 6 * 3600) return m;
    return `<button class="tmr" data-sec="${sec}" data-label="${esc(r.title)}・手順${n}" aria-label="${m}のタイマーを始める">${ic.timer}${m}</button>`;
  });
}
const wakePill = () => `<span class="wake" data-wake hidden></span>`;
function viewDetail(r){
  const cur = curServ(r), base = r.servings || 2;
  const src = r.src || {};
  const srcBox = src.url ? (src.type === 'youtube'
      ? `<div class="grp src"><a class="src-btn" href="${esc(src.url)}" target="_blank" rel="noopener">${ic.play}YouTubeで動画を開く</a>
         <p class="small">動画が始まったらホームに戻ると小窓になります。このアプリに戻れば、小窓を浮かせたままレシピを見られます。</p></div>`
      : `<div class="grp src"><a class="src-btn" href="${esc(src.url)}" target="_blank" rel="noopener">${ic.ext}${esc(src.label || '元のページ')}で開く</a></div>`)
    : '';
  return `
  <div class="hero">${photoBox(r)}<button class="hero-back" data-back aria-label="一覧へ戻る">${ic.back}</button></div>
  <div class="sheet">
    <div class="d-head">
      <h1>${esc(r.title)}</h1>
      <button class="rbtn${r.fav ? ' fav-on' : ''}" data-fav aria-pressed="${!!r.fav}" aria-label="お気に入り">${ic.star}</button>
      <button class="rbtn" data-edit aria-label="編集">${ic.edit}</button>
    </div>
    <p class="d-meta">${esc(r.cat)} — ${esc(r.time || '—')} — ${esc(src.label || '手入力')}${r.wine ? ' — <em>ワイン会</em>' : ''}</p>
    ${(r.tags || []).length ? `<div class="tags">${r.tags.map(t => `<span># ${esc(t)}</span>`).join('')}</div>` : ''}
    ${srcBox}
    ${wakePill()}
    <section class="grp">
      <div class="grp-head"><h2>材料<small>${cur}人分${cur !== base ? `（元は${base}人分）` : ''}</small></h2>
        <label class="mini-sw"><input type="checkbox" id="gramT"${prefs.gram ? ' checked' : ''}>g・大さじ換算</label></div>
      <div id="ingList">${ingHTML(r, 'ck')}</div>
      ${(r.ing || []).length ? '<button class="linkbtn" data-clearck>✓をすべて外す</button>' : ''}
    </section>
    <section class="grp">
      <div class="grp-head"><h2>作り方</h2><span class="small">赤い時間を押すとタイマー</span></div>
      ${(r.steps || []).length
        ? `<ol class="steps">${r.steps.map((s, i) => `<li><span class="sn">${i + 1}</span><div>${stepText(r, s, i + 1)}</div></li>`).join('')}</ol>`
        : '<p class="ing-empty">作り方が入っていません。</p>'}
    </section>
  </div>`;
}
function barDetail(r){
  const cur = curServ(r), base = r.servings || 2;
  return `<button class="btn sq home" data-back aria-label="一覧へ戻る">${ic.back}<span>一覧</span></button>
    <div class="stepper"><button data-serv="-1" aria-label="人数を減らす">${ic.minus}</button><output>${cur}人分${cur !== base ? `<small>元${base}人</small>` : ''}</output><button data-serv="1" aria-label="人数を増やす">${ic.plus}</button></div>
    <button class="btn primary grow" data-cook${(r.steps || []).length ? '' : ' disabled'}>料理をはじめる</button>`;
}
function viewCook(r){
  const n = r.steps.length, i = state.step;
  return `
  <div class="cook-top"><span class="t">${esc(r.title)}</span>${wakePill()}</div>
  <div class="dots">${r.steps.map((_, k) => `<span class="dot ${k < i ? 'done' : k === i ? 'cur' : ''}"></span>`).join('')}</div>
  <div class="cook-card" id="cookCard">
    <div class="cook-no">${i + 1}<small> / ${n}</small></div>
    <p class="cook-text">${stepText(r, r.steps[i], i + 1)}</p>
  </div>
  <p class="cook-hint">左右にスワイプしても進めます</p>
  <details class="cook-ing"><summary>材料（${curServ(r)}人分）</summary><div>${ingHTML(r, 'cck')}</div></details>`;
}
function barCook(r){
  const last = state.step >= r.steps.length - 1;
  return `<button class="btn" data-endcook>終了</button>
    <button class="btn grow" data-prev${state.step === 0 ? ' disabled' : ''}>${ic.back}前へ</button>
    <button class="btn primary grow" data-next>${last ? '完成！' : `次へ${ic.next}`}</button>`;
}

/* =========================================================
 * 追加・編集
 * ========================================================= */
function viewAdd(edit){
  return `
  <div class="add-top"><h1>${edit ? 'レシピを編集' : 'レシピを追加'}</h1></div>
  ${edit ? '' : `
  <div class="seg" role="tablist">
    <button role="tab" data-tab="url" aria-selected="${state.tab === 'url'}">URLから</button>
    <button role="tab" data-tab="paste" aria-selected="${state.tab === 'paste'}">文章を貼る</button>
    <button role="tab" data-tab="manual" aria-selected="${state.tab === 'manual'}">手入力</button>
  </div>
  <div class="imp" data-pane="url"${state.tab === 'url' ? '' : ' hidden'}>
    <p>デリッシュキッチン・クラシル・クックパッド・YouTubeなどのURLを貼って「読み込む」を押すと、材料・作り方・写真が入ります。</p>
    <div class="inrow"><input id="iUrl" type="url" inputmode="url" placeholder="https://…" aria-label="レシピのURL" autocomplete="off"><button class="btn sq" data-paste="iUrl" aria-label="貼り付け">${ic.paste}</button></div>
    <button class="btn primary" id="iUrlGo">読み込む</button>
  </div>
  <div class="imp" data-pane="paste"${state.tab === 'paste' ? '' : ' hidden'}>
    <p>Instagramの説明文や、写真から「テキストをコピー」した文章を貼ってください。「材料」「作り方」の見出しで自動で分けます。</p>
    <textarea id="iText" rows="8" placeholder="ここに貼り付け" aria-label="貼り付ける文章"></textarea>
    <input id="iTextUrl" type="url" inputmode="url" placeholder="投稿や動画のURL（あれば）" aria-label="投稿や動画のURL" autocomplete="off">
    <div class="inrow"><button class="btn" data-paste="iText">${ic.paste}貼り付け</button><button class="btn primary grow" id="iParse">振り分ける</button></div>
  </div>
  <div class="imp" data-pane="manual"${state.tab === 'manual' ? '' : ' hidden'}><p>下の欄に直接入力してください。</p></div>`}
  <div id="impMsg"></div>
  <section class="form" id="form">
    <label class="photo-pick" for="fPhoto"><img id="fPhotoPrev" alt="完成写真" hidden referrerpolicy="no-referrer">
      <span class="photo-empty" id="fPhotoEmpty">${ic.camera}完成写真を選ぶ</span>
      <input type="file" id="fPhoto" accept="image/*" aria-label="完成写真を選ぶ"></label>
    <label class="fld"><span>料理名</span><input type="text" id="fTitle" placeholder="例：鶏もも肉の照り焼き"></label>
    <div class="row2">
      <label class="fld"><span>カテゴリ</span><select id="fCat">${CATS.map(c => `<option>${c}</option>`).join('')}</select></label>
      <label class="fld"><span>何人分</span><input type="number" id="fServ" inputmode="numeric" min="1" max="50" value="2"></label>
    </div>
    <label class="fld"><span>時間のめやす</span><input type="text" id="fTime" placeholder="例：20分"></label>
    <label class="sw"><input type="checkbox" id="fWine">ワイン会向け</label>
    <label class="fld"><span>タグ（「、」で区切る）</span><input type="text" id="fTags" placeholder="例：定番、作り置き"></label>
    <label class="fld"><span>元のURL</span><input type="url" id="fUrl" inputmode="url" placeholder="https://…" autocomplete="off"></label>
    <label class="fld"><span>材料（1行に1つ。「材料名　分量」）</span><textarea id="fIng" rows="8" placeholder="鶏もも肉　1枚&#10;醤油　大さじ2"></textarea></label>
    <div class="fld"><span>作り方</span>
      <ol class="st-list" id="fSteps"></ol>
      <button type="button" class="btn st-add" data-st="add">${ic.plus}手順を追加</button>
    </div>
    ${edit ? `<button class="danger" id="fDel">このレシピを消す</button>` : ''}
  </section>`;
}
const barAdd = () => `<button class="btn" data-cancel>やめる</button><button class="btn primary grow" data-save>保存する</button>`;

function setPhotoPreview(src){
  const img = $('#fPhotoPrev'), empty = $('#fPhotoEmpty'); if (!img) return;
  img.hidden = !src; if (src) img.src = src; else img.removeAttribute('src');
  empty.hidden = !!src;
}
function resetForm(){ form.photoBlob = null; form.photoRemote = null; form.keepPid = ''; form.src = null; }
function fillForm(o){
  $('#fTitle').value = o.title || '';
  $('#fCat').value = CATS.includes(o.cat) ? o.cat : '主菜';
  $('#fServ').value = o.servings || 2;
  $('#fTime').value = o.time || '';
  $('#fWine').checked = !!o.wine;
  $('#fTags').value = (o.tags || []).join('、');
  $('#fUrl').value = (o.src && o.src.url) || '';
  $('#fIng').value = (o.ing || []).map(x => x.amt ? `${x.name}　${x.amt}` : x.name).join('\n');
  setSteps(o.steps || []);
}

/* 作り方：1手順＝1つの箱。改行を入れると、箱から出たときに別の手順に分かれる */
const stepRowHTML = text => `<li class="st">
  <span class="st-n" aria-hidden="true"></span>
  <textarea class="st-tx" rows="2" aria-label="手順" placeholder="例：皮目から中火で5分焼く">${esc(text)}</textarea>
  <span class="st-ops">
    <button type="button" class="st-b" data-st="up" aria-label="ひとつ上へ">${ic.up}</button>
    <button type="button" class="st-b" data-st="down" aria-label="ひとつ下へ">${ic.down}</button>
    <button type="button" class="st-b del" data-st="del" aria-label="この手順を消す">${ic.close}</button>
  </span>
</li>`;
function growStep(t){ t.style.height = 'auto'; if (t.scrollHeight) t.style.height = (t.scrollHeight + 2) + 'px'; }
function renumberSteps(){
  const rows = [...document.querySelectorAll('#fSteps .st')];
  rows.forEach((li, i) => {
    li.querySelector('.st-n').textContent = i + 1;
    li.querySelector('[data-st="up"]').disabled = i === 0;
    li.querySelector('[data-st="down"]').disabled = i === rows.length - 1;
    li.querySelector('.st-tx').setAttribute('aria-label', `手順${i + 1}`);
  });
}
function setSteps(list){
  const ol = $('#fSteps'); if (!ol) return;
  ol.innerHTML = (list.length ? list : ['']).map(stepRowHTML).join('');
  renumberSteps();
  ol.querySelectorAll('.st-tx').forEach(growStep);
}
function getSteps(){
  return [...document.querySelectorAll('#fSteps .st-tx')].flatMap(t => t.value.split('\n')).map(s => s.trim()).filter(Boolean);
}
function stepAction(btn){
  const op = btn.dataset.st;
  if (op === 'add'){
    $('#fSteps').insertAdjacentHTML('beforeend', stepRowHTML(''));
    renumberSteps();
    const t = $('#fSteps .st:last-child .st-tx'); growStep(t); t.focus();
    t.scrollIntoView({ block: 'center', behavior: 'smooth' });
    return;
  }
  const li = btn.closest('.st'); if (!li) return;
  if (op === 'up' && li.previousElementSibling) li.parentNode.insertBefore(li, li.previousElementSibling);
  else if (op === 'down' && li.nextElementSibling) li.parentNode.insertBefore(li.nextElementSibling, li);
  else if (op === 'del'){
    const t = li.querySelector('.st-tx');
    // 文字が入っている手順は、押し間違いを防ぐため2回押しで消す
    if (t.value.trim() && !btn.classList.contains('armed')){
      btn.classList.add('armed'); btn.setAttribute('aria-label', 'もう一度押すと消します');
      setTimeout(() => { btn.classList.remove('armed'); btn.setAttribute('aria-label', 'この手順を消す'); }, 2500);
      toast('もう一度押すと、この手順を消します');
      return;
    }
    if (li.parentNode.children.length === 1){ t.value = ''; growStep(t); return; }
    li.remove();
  }
  renumberSteps();
  if (op !== 'del') btn.focus();
}
function splitStepBox(t){
  const parts = t.value.split('\n').map(s => s.trim()).filter(Boolean);
  if (parts.length < 2) return;
  const li = t.closest('.st');
  t.value = parts[0]; growStep(t);
  li.insertAdjacentHTML('afterend', parts.slice(1).map(stepRowHTML).join(''));
  renumberSteps();
  document.querySelectorAll('#fSteps .st-tx').forEach(growStep);
}
function showMsg(text){ const el = $('#impMsg'); if (el) el.innerHTML = text ? `<p class="msg">${esc(text)}</p>` : ''; }

function applyDraft(d){
  let ing = (d.ingredients || []).map(splitIng).filter(Boolean);
  let steps = d.steps || [];
  let title = d.title || '', serv = d.servings || 0;
  if ((!ing.length || !steps.length) && d.rawText){
    const p = parseText(d.rawText);
    if (!ing.length) ing = p.ing;
    if (!steps.length) steps = p.steps;
    if (!serv) serv = p.servings;
    if (!title) title = p.title;
  }
  const src = detectSrc(d.url) || { type: 'site', label: d.site || 'Webサイト', url: d.url };
  if (d.site) src.label = d.site;
  fillForm({ title, cat: guessCat(title + ' ' + (d.category || '')), servings: serv || 2, time: d.time || '', tags: [], wine: false, src, ing, steps });
  form.src = src; form.photoBlob = null; form.keepPid = '';
  form.photoRemote = d.image || null; setPhotoPreview(form.photoRemote);
  if (!ing.length && !steps.length){
    if (d.rawText) setSteps(d.rawText.split('\n').map(s => s.trim()).filter(Boolean));
    showMsg('材料と作り方を見つけられませんでした。説明文を1行ずつ「作り方」に入れたので、いらない行を消して材料に移してください。');
  } else {
    showMsg(`読み込みました：材料${ing.length}個・手順${steps.length}つ。確認して「保存する」を押してください。`);
  }
}

async function saveForm(){
  const title = $('#fTitle').value.trim();
  if (!title){ showMsg('料理名を入れてください。'); $('#fTitle').focus(); window.scrollTo(0, 0); return; }
  const old = state.editId ? byId(state.editId) : null;
  const url = $('#fUrl').value.trim();
  let src = detectSrc(url);
  if (src && form.src && form.src.url === url) src = form.src;
  if (!src) src = (old && !(old.src || {}).url) ? old.src : (form.src && !form.src.url ? form.src : { type: 'manual', label: '手入力', url: '' });
  const id = old ? old.id : 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const rec = {
    id, title, cat: $('#fCat').value,
    servings: Math.max(1, Math.min(50, parseInt($('#fServ').value, 10) || 2)), time: $('#fTime').value.trim(),
    tags: $('#fTags').value.split(/[、,，]/).map(s => s.trim()).filter(Boolean),
    wine: $('#fWine').checked, fav: old ? !!old.fav : false, src,
    ing: $('#fIng').value.split('\n').map(l => l.trim()).filter(Boolean).map(splitIng).filter(Boolean),
    steps: getSteps(),
    photoId: form.keepPid || '', created: old ? old.created : '', updated: nowStr(),
  };
  const extra = {};
  if (form.photoBlob){
    const pid = 'local-' + id + '-' + Date.now().toString(36);
    await DB.put('photos', pid, form.photoBlob);
    photoUrls.set(pid, URL.createObjectURL(form.photoBlob));
    rec.photoId = pid;
    extra.photo = await blobToDataURL(form.photoBlob);
  } else if (form.photoRemote){
    rec.photoId = ''; rec._remote = form.photoRemote; extra.photoUrl = form.photoRemote;
  }
  if (old){ recipes[recipes.indexOf(old)] = rec; delete state.servings[id]; delete state.checked[id]; }
  else recipes.unshift(rec);
  await saveRecipes();
  enqueueSave(rec, extra);
  resetForm(); state.editId = null; state.view = 'detail'; state.id = id; render();
  toast('保存しました');
}

/* =========================================================
 * はじめての接続
 * ========================================================= */
function parseConn(code){
  try {
    let s = String(code || '').trim().replace(/^.*#connect=/, '').replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    const o = JSON.parse(atob(s));
    if (o && /^https:\/\/script\.google\.com\//.test(o.u) && o.k) return { u: o.u, k: o.k };
  } catch (e) {}
  return null;
}
function viewSetup(){
  return `
  <div class="setup">
    <div><p class="eyebrow">EIN'S KITCHEN</p><h1>レシピ帳</h1></div>
    <p>最初に一度だけ、あなたのGoogleとつなぎます。手順書のとおりにコピーした「接続コード」を貼り付けて、「つなぐ」を押してください。</p>
    <textarea id="connCode" rows="5" placeholder="接続コード" aria-label="接続コード">${esc(state.connectCode)}</textarea>
    <button class="btn" data-paste="connCode">${ic.paste}貼り付け</button>
    <div id="impMsg"></div>
  </div>`;
}
const barSetup = () => `<button class="btn primary grow" id="connGo">つなぐ</button>`;
function viewConnectHelp(){
  return `
  <div class="setup">
    <div><p class="eyebrow">EIN'S KITCHEN</p><h1>レシピ帳</h1></div>
    <p>このページを、iPhoneのホーム画面にアプリとして追加します。</p>
    <ol>
      <li>下の<b>「接続コードをコピー」</b>を押す</li>
      <li>画面下の<b>共有ボタン</b>（□に↑）→<b>「ホーム画面に追加」</b></li>
      <li>ホーム画面の<b>「レシピ帳」</b>を開き、<b>「貼り付け」→「つなぐ」</b></li>
    </ol>
    <div id="impMsg"></div>
  </div>`;
}
const barConnectHelp = () => `<button class="btn primary grow" id="copyConn">接続コードをコピー</button>`;

async function connect(code){
  const cfg = parseConn(code);
  if (!cfg){ showMsg('接続コードを読めませんでした。最初から最後まで全部コピーできているか確かめてください。'); return; }
  const btn = $('#connGo'); if (btn){ btn.disabled = true; btn.textContent = 'つないでいます…'; }
  const prev = config; config = cfg;
  try {
    await api('ping');
    saveJSON('recipe-config', cfg);
    if (location.hash) history.replaceState(null, '', location.pathname);
    state.view = 'list'; render(); toast('Googleとつながりました');
    pull(true);
  } catch (e) {
    config = prev;
    showMsg(e.offline ? '電波が届いていないようです。電波のある所でもう一度押してください。' : `つなげませんでした：${e.message}`);
    if (btn){ btn.disabled = false; btn.textContent = 'つなぐ'; }
  }
}

/* =========================================================
 * 設定パネル
 * ========================================================= */
function syncInfoHTML(){
  const t = sync.last ? new Date(sync.last).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) : '—';
  return `<div class="kv"><span>レシピ</span><span>${recipes.length}件</span></div>
    <div class="kv"><span>最後にGoogleと同期</span><span>${t}</span></div>
    <div class="kv"><span>送信待ち</span><span>${queue.length}件</span></div>
    ${sync.error ? `<div class="kv"><span>状態</span><span>${esc(sync.error)}</span></div>` : ''}`;
}
let armed = '';
function openPanel(){
  armed = '';
  $('#sheet').innerHTML = `<div class="scrim" data-close-sheet></div>
  <div class="panel" role="dialog" aria-label="設定"><div class="panel-in">
    <h2>文字の大きさ</h2>
    <div class="fontopts">${[[16,'標準'],[18,'大'],[20,'特大'],[22,'最大']].map(([v, l]) => `<button class="fopt" data-font="${v}" aria-pressed="${prefs.font === v}" style="font-size:${v}px">${l}</button>`).join('')}</div>
    <h2>Googleとの同期</h2>
    <div class="grp" id="syncInfo">${syncInfoHTML()}</div>
    <button class="btn" data-syncnow>今すぐ同期する</button>
    ${sheetUrl ? `<a class="btn" href="${esc(sheetUrl)}" target="_blank" rel="noopener">${ic.ext}スプレッドシートを開く</a>` : ''}
    <button class="btn" data-update>アプリを最新の版にする</button>
    <button class="btn" data-reconnect>Googleとつなぎ直す</button>
    <button class="btn primary" data-close-sheet>閉じる</button>
  </div></div>`;
}
const closePanel = () => { $('#sheet').innerHTML = ''; };

/* =========================================================
 * 描画
 * ========================================================= */
// 一覧から開いた画面では、iPhoneの「左端から右へなぞって戻る」を使えるように履歴を1つ積んでおく。
// 積んだ分は使い回す（ボタンで戻ったときに history.back() を呼ぶと、すぐ次を開いたとき順番が入れ違うため）。
const isSub = v => v === 'detail' || v === 'cook' || v === 'add';
let lastView = '', listY = 0, histArmed = false;
function armHistory(){ if (!histArmed){ history.pushState({ sub: 1 }, ''); histArmed = true; } }
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
window.addEventListener('popstate', () => {
  if (!histArmed) return;
  histArmed = false;
  if (state.view === 'detail') go('list');
  // 入力中・料理中は、うっかりなぞっても画面を変えない
  else if (state.view === 'add'){ armHistory(); toast('「やめる」か「保存する」を押してください'); }
  else if (state.view === 'cook'){ armHistory(); toast('レシピに戻るときは「終了」を押してください'); }
});
function render(keepScroll){
  const y = window.scrollY;
  if (lastView === 'list' && state.view !== 'list') listY = y;
  if (isSub(state.view)) armHistory();
  const app = $('#app'), bar = $('#bar');
  const r = state.id ? byId(state.id) : null;
  const setBar = html => { bar.innerHTML = html ? `<div class="bar-in">${html}</div>` : ''; };
  if (state.view === 'connectHelp'){ app.innerHTML = viewConnectHelp(); setBar(barConnectHelp()); }
  else if (!config){ state.view = 'setup'; app.innerHTML = viewSetup(); setBar(barSetup()); }
  else if (state.view === 'detail' && r){ app.innerHTML = viewDetail(r); setBar(barDetail(r)); }
  else if (state.view === 'cook' && r && (r.steps || []).length){ app.innerHTML = viewCook(r); setBar(barCook(r)); bindSwipe(); }
  else if (state.view === 'add'){
    const er = state.editId ? byId(state.editId) : null;
    app.innerHTML = viewAdd(!!er); setBar(barAdd());
    if (er){
      fillForm(er); form.src = er.src; form.keepPid = er.photoId || ''; form.photoRemote = er._remote || null;
      if (er._remote) setPhotoPreview(er._remote);
      else if (er.photoId) photoURL(er.photoId).then(u => { if (u && !form.photoBlob) setPhotoPreview(u); });
    } else setSteps([]);
  }
  else { state.view = 'list'; app.innerHTML = viewList(); setBar(barList()); }
  updSyncUI(); // 件数の行で見出しの高さが変わるので、位置を戻す前に入れる
  // 一覧に戻ったときは、さっき見ていた所に戻す
  window.scrollTo(0, keepScroll ? y : state.view === 'list' && lastView !== 'list' ? listY : 0);
  lastView = state.view;
  hydratePhotos(app);
  wantWake(state.view === 'detail' || state.view === 'cook');
}
function go(view, id){ state.view = view; if (id !== undefined) state.id = id; render(); }

/* =========================================================
 * 画面を暗くしない
 * ========================================================= */
let wakeLock = null, wakeState = 'off';
async function wantWake(on){
  if (on){
    if (!wakeLock){
      try {
        if (!('wakeLock' in navigator)) throw new Error('unsupported');
        wakeLock = await navigator.wakeLock.request('screen'); wakeState = 'on';
        wakeLock.addEventListener('release', () => { wakeLock = null; wakeState = 'off'; updWake(); });
      } catch (e) { wakeState = 'ng'; }
    }
  } else if (wakeLock){ try { await wakeLock.release(); } catch (e) {} wakeLock = null; wakeState = 'off'; }
  updWake();
}
function updWake(){
  document.querySelectorAll('[data-wake]').forEach(el => {
    el.hidden = wakeState !== 'on';
    el.classList.toggle('on', wakeState === 'on');
    el.textContent = '画面は暗くなりません';
  });
}

/* =========================================================
 * タイマー
 * ========================================================= */
let timers = [], tid = 0, actx = null, ticking = null;
function ensureAudio(){ try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); } catch (e) {} }
function beep(){
  if (!actx) return;
  const t = actx.currentTime;
  for (let i = 0; i < 3; i++){
    const o = actx.createOscillator(), g = actx.createGain(), s = t + i * 0.35;
    o.frequency.value = 880; o.connect(g); g.connect(actx.destination);
    g.gain.setValueAtTime(0.0001, s); g.gain.exponentialRampToValueAtTime(0.35, s + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, s + 0.25);
    o.start(s); o.stop(s + 0.27);
  }
}
const fmtT = ms => { const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`; };
const remainOf = t => t.running ? t.endAt - Date.now() : t.remain;
function startTimer(sec, label){
  ensureAudio();
  timers.push({ id: ++tid, label, endAt: Date.now() + sec * 1000, remain: sec * 1000, running: true, done: false, lastBeep: 0, beeps: 0 });
  renderTimers();
  if (!ticking) ticking = setInterval(tick, 250);
}
function renderTimers(){
  $('#timers').innerHTML = timers.length ? `<div class="tms">${timers.map(t => `
    <div class="tm${t.done ? ' done' : t.running ? '' : ' paused'}">
      <button class="tm-main" data-tm-toggle="${t.id}"><span class="tm-l">${esc(t.label)}</span>
        <span class="tm-t" data-tmt="${t.id}">${t.done ? '時間です！' : fmtT(remainOf(t))}<small>${t.done ? '押して止める' : t.running ? '押して一時停止' : '押して再開'}</small></span></button>
      <button class="tm-x" data-tm-close="${t.id}" aria-label="タイマーを消す">${ic.close}</button>
    </div>`).join('')}</div>` : '';
}
function tick(){
  const now = Date.now(); let structural = false;
  for (const t of timers){
    if (t.running && !t.done){
      const rem = t.endAt - now;
      if (rem <= 0){ t.done = true; t.running = false; structural = true; }
      else { const el = document.querySelector(`[data-tmt="${t.id}"]`); if (el && el.firstChild) el.firstChild.nodeValue = fmtT(rem); }
    }
    if (t.done && t.beeps < 6 && now - t.lastBeep > 3000){ beep(); try { navigator.vibrate && navigator.vibrate([300, 150, 300]); } catch (e) {} t.lastBeep = now; t.beeps++; }
  }
  if (structural) renderTimers();
  if (!timers.length){ clearInterval(ticking); ticking = null; }
}

/* =========================================================
 * 料理モードのスワイプ
 * ========================================================= */
function bindSwipe(){
  const el = $('#cookCard'); if (!el) return;
  let x0 = null, y0 = null;
  el.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  el.addEventListener('touchend', e => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; x0 = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) moveStep(dx < 0 ? 1 : -1);
  });
}
function moveStep(d){
  const r = byId(state.id); if (!r) return go('list');
  const ns = state.step + d;
  if (ns < 0) return;
  if (ns >= r.steps.length){ go('detail'); return; }
  state.step = ns; render();
}

/* =========================================================
 * 操作
 * ========================================================= */
async function pasteInto(id){
  const el = document.getElementById(id); if (!el) return;
  try {
    const t = await navigator.clipboard.readText();
    if (t){ el.value = t; el.dispatchEvent(new Event('input', { bubbles: true })); return; }
  } catch (e) {}
  el.focus(); toast('長押しして「ペースト」を選んでください');
}

document.addEventListener('click', async e => {
  const t = e.target.closest('button, [data-close-sheet]'); if (!t) return;
  const d = t.dataset;
  const r = state.id ? byId(state.id) : null;
  if (d.open){ state.step = 0; go('detail', d.open); }
  else if (d.filter){ state.filter = d.filter; $('#list').innerHTML = listItemsHTML(); $('#chips').innerHTML = chipsHTML(); hydratePhotos($('#list')); }
  else if ('back' in d){ go('list'); }
  else if (d.serv && r){ state.servings[r.id] = Math.max(1, Math.min(50, curServ(r) + +d.serv)); render(true); }
  else if ('cook' in d){ state.step = 0; go('cook'); }
  else if ('prev' in d){ moveStep(-1); }
  else if ('next' in d){ moveStep(1); }
  else if ('endcook' in d){ go('detail'); }
  else if (d.sec){ startTimer(+d.sec, d.label); }
  else if (d.tmToggle){
    const tm = timers.find(x => x.id === +d.tmToggle); if (!tm) return;
    if (tm.done) timers = timers.filter(x => x !== tm);
    else if (tm.running){ tm.remain = tm.endAt - Date.now(); tm.running = false; }
    else { tm.endAt = Date.now() + tm.remain; tm.running = true; }
    renderTimers();
  }
  else if (d.tmClose){ timers = timers.filter(x => x.id !== +d.tmClose); renderTimers(); }
  else if ('fav' in d && r){ r.fav = !r.fav; await saveRecipes(); enqueueSave(r); render(true); }
  else if ('edit' in d && r){ resetForm(); state.editId = r.id; go('add'); }
  else if ('add' in d){ resetForm(); state.editId = null; state.tab = 'url'; go('add'); }
  else if ('cancel' in d){ const back = state.editId ? 'detail' : 'list'; state.editId = null; resetForm(); go(back); }
  else if ('save' in d){ t.disabled = true; try { await saveForm(); } finally { t.disabled = false; } }
  else if (d.paste){ pasteInto(d.paste); }
  else if (d.st){ stepAction(t); }
  else if (d.tab){
    state.tab = d.tab;
    document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === d.tab));
    document.querySelectorAll('[data-pane]').forEach(p => p.hidden = p.dataset.pane !== d.tab);
    showMsg('');
  }
  else if (t.id === 'iUrlGo'){
    const url = $('#iUrl').value.trim();
    if (!/^https?:\/\//.test(url)){ showMsg('「https://」から始まるURLを貼ってください。'); return; }
    t.disabled = true; t.textContent = '読み込み中…';
    try {
      const j = await api('import', { url });
      applyDraft(j.draft);
      $('#form').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      showMsg(err.offline ? '電波が届いていないようです。電波のある所でもう一度押してください。' : err.message);
    } finally { t.disabled = false; t.textContent = '読み込む'; }
  }
  else if (t.id === 'iParse'){
    const raw = $('#iText').value;
    if (!raw.trim()){ showMsg('文章を貼り付けてから押してください。'); return; }
    const p = parseText(raw);
    const url = $('#iTextUrl').value.trim();
    const src = detectSrc(url) || { type: 'paste', label: '貼り付け', url: '' };
    form.src = src;
    if (!p.ing.length && !p.steps.length){
      fillForm({ title: p.title, cat: p.cat, servings: p.servings || 2, steps: [raw.trim()], src });
      showMsg('「材料」「作り方」の見出しが見つからなかったので、全文を「作り方」に入れました。手で分けてください。');
    } else {
      fillForm(Object.assign({}, p, { servings: p.servings || 2, src }));
      showMsg(`振り分けました：材料${p.ing.length}個・手順${p.steps.length}つ。確認して「保存する」を押してください。`);
    }
    $('#form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  else if (t.id === 'fDel'){
    if (!t.classList.contains('armed')){ t.classList.add('armed'); t.textContent = 'もう一度押すと消します'; return; }
    const id = state.editId;
    recipes = recipes.filter(x => x.id !== id); await saveRecipes(); enqueueDelete(id);
    state.editId = null; state.id = null; resetForm(); go('list'); toast('消しました（スプレッドシートの「削除」シートに残っています）');
  }
  else if ('clearck' in d && r){ state.checked[r.id] = []; render(true); }
  else if (t.id === 'connGo'){ connect($('#connCode').value); }
  else if (t.id === 'copyConn'){
    const code = state.connectCode;
    try { await navigator.clipboard.writeText(code); showMsg('コピーしました。次に、共有ボタンから「ホーム画面に追加」を押してください。'); }
    catch (err) { showMsg('コピーできませんでした。もう一度押してください。'); }
  }
  else if ('listmode' in d){ prefs.list = d.listmode; savePrefs(); render(true); }
  else if ('settings' in d){ openPanel(); }
  else if (d.font){ prefs.font = +d.font; savePrefs(); applyFont(); openPanel(); }
  else if ('syncnow' in d){ t.disabled = true; await pull(true); await flush(); t.disabled = false; toast(sync.state === 'ok' ? '同期しました' : syncText() || '同期できませんでした'); }
  else if ('update' in d){
    t.disabled = true; t.textContent = '確認しています…';
    try { const reg = await navigator.serviceWorker.getRegistration(); if (reg) await reg.update(); } catch (err) {}
    setTimeout(() => location.reload(), 600);
  }
  else if ('reconnect' in d){
    if (armed !== 'reconnect'){ armed = 'reconnect'; t.textContent = 'もう一度押すと接続を外します（レシピは消えません）'; return; }
    config = null; saveJSON('recipe-config', null); closePanel(); state.view = 'setup'; render();
  }
  else if ('closeSheet' in d){ closePanel(); }
});

document.addEventListener('change', async e => {
  const el = e.target;
  if (el.dataset.ck !== undefined){
    const r = byId(state.id); if (!r) return;
    const i = +el.dataset.ck; checks(r)[i] = el.checked;
    document.querySelectorAll(`[data-ck="${i}"]`).forEach(x => { x.checked = el.checked; x.closest('.ing').classList.toggle('on', el.checked); });
  } else if (el.id === 'gramT'){
    prefs.gram = el.checked; savePrefs(); const r = byId(state.id); if (r) $('#ingList').innerHTML = ingHTML(r, 'ck');
  } else if (el.id === 'fPhoto' && el.files && el.files[0]){
    const tmp = URL.createObjectURL(el.files[0]);
    try {
      form.photoBlob = await resizeToBlob(tmp, 1200, 0.82); form.photoRemote = null;
      setPhotoPreview(URL.createObjectURL(form.photoBlob));
    } catch (err) { showMsg(err.message); }
    finally { URL.revokeObjectURL(tmp); }
  }
});
document.addEventListener('input', e => {
  if (e.target.id === 'q'){ state.q = e.target.value; const l = $('#list'); l.innerHTML = listItemsHTML(); hydratePhotos(l); }
  if (e.target.classList.contains('st-tx')) growStep(e.target);
});
// 手順の箱に改行や複数行の貼り付けがあったら、箱から出たときに別々の手順に分ける
document.addEventListener('focusout', e => {
  if (e.target.classList && e.target.classList.contains('st-tx')) splitStepBox(e.target);
});
document.addEventListener('keydown', e => {
  if (state.view !== 'cook' || e.target.closest('input, textarea, select')) return;
  if (e.key === 'ArrowRight') moveStep(1);
  if (e.key === 'ArrowLeft') moveStep(-1);
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (state.view === 'detail' || state.view === 'cook') wantWake(true);
  pull(); flush();
});
window.addEventListener('online', () => { flush(); pull(true); });

/* =========================================================
 * 起動
 * ========================================================= */
(async () => {
  sheetUrl = loadJSON('recipe-sheet') || '';
  const hashCode = (location.hash.match(/#connect=([^&]+)/) || [])[1];
  if (hashCode){
    state.connectCode = decodeURIComponent(hashCode);
    if (!isStandalone && !config){ state.view = 'connectHelp'; render(); return; }
    if (!config){ render(); connect(state.connectCode); return; }
    history.replaceState(null, '', location.pathname);
  }
  recipes = (await DB.get('kv', 'recipes')) || [];
  queue = (await DB.get('kv', 'queue')) || [];
  render();
  if (config){ pull(true); flush(); }
})();

if ('serviceWorker' in navigator){
  window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}); });
}
})();
