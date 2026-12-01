// パプリカの書き出しファイル（.paprikarecipes）を、レシピ帳に入れる形（JSON）に変える。
// 使い方: node tools/paprika-convert.js <展開したフォルダ> <元ページのHTMLフォルダ> <出力.json> [飛ばす料理名...] [--photo 10=2]
//   展開したフォルダ … .paprikarecipes を unzip した中身（1レシピ＝1ファイル、gzipのJSON）
//   元ページのHTMLフォルダ … 元のURLがあるレシピのページを「<順番>.html」で保存したもの（無ければ空フォルダ）
// 元のURLがあるレシピは元ページから読み直し（材料が抜けていることが多いため）、無いものはパプリカの文章を整える。
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { parseRecipePage_, servingsFrom_ } = require('../gas/Import.js');

// アプリ本体（app.js）の「材料の分け方」「カテゴリの推測」をそのまま使う
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'app', 'app.js'), 'utf8');
const pick = (from, to) => appSrc.slice(appSrc.indexOf(from), appSrc.indexOf(to));
const { splitIng, guessCat } = new Function(
  pick('const toHalf', 'const gcd') + pick('function splitIng', 'function cleanTitle') + pick('function guessCat', 'function parseText') +
  'return { splitIng, guessCat };')();

const args = process.argv.slice(2);
const PHOTO_PICK = {};
for (let i = args.length - 2; i >= 0; i--){
  if (args[i] === '--photo'){ args[i + 1].split(',').forEach(kv => { const [k, v] = kv.split('='); PHOTO_PICK[+k] = v; }); args.splice(i, 2); }
}
const [rawDir, pageDir, outFile, ...skip] = args;

const SEP = /^[⸻\-—―_=＝ー〜~・.。\s]+$/;
const NUM = /^(?:\d{1,2}\s*[\.．、)）]\s*|\d{1,2}\s+(?=\S)|[（(]\d{1,2}[)）]\s*|[①-⑳]\s*)/;
const HEAD = /^(?:■|□|◆|●|🕒|🛒|【|〈|＜|<|《)\s*(.*?)\s*(?:】|〉|＞|>|》)?\s*$/;
const BULLET = /^[•*・\-]\s*/;

const lines = t => String(t || '').split(/\r\n|\r|\n/).map(s => s.replace(/\t/g, ' ').replace(/[ 　]+$/, '').trim());
const isSep = s => !s || SEP.test(s) || /^\[photo:\d+\]$/.test(s) || /旧写真/.test(s);
// 閉じかっこが余っているとき（「【ブリオッシュ風パヴェ）】」など）だけ末尾のかっこを落とす
const balance = t => { const o = (t.match(/[（(]/g) || []).length, c = (t.match(/[)）]/g) || []).length; return c > o ? t.replace(/[)）]+$/, '') : t; };
const headText = s => { const m = s.match(HEAD); return m && !/^【.*】.+/.test(s) ? balance(m[1].replace(/】+$/, '').trim()) : null; };

/** 材料の文章 → { ing, time, servText } */
function cleanIngredients(text){
  const out = { ing: [], time: '', servText: '' };
  const ls = lines(text).filter(s => !isSep(s));
  const hasBullets = ls.some(s => BULLET.test(s));
  let sec = 'ing';
  for (const raw of ls){
    let s = raw;
    const h = headText(s);
    const plainHead = hasBullets && !BULLET.test(s) && !/[0-9０-９]/.test(s);
    if (h !== null || plainHead || /^[A-DＡ-Ｄ]$/.test(s)){
      const t = h !== null ? h : s;
      if (/材料/.test(t)) { sec = 'ing'; const m = t.match(/[（(]([^)）]+)/); if (m) out.servText = m[1]; continue; }
      if (/調理時間|時間/.test(t)) { sec = 'time'; continue; }
      if (/^人数|分量$/.test(t)) { sec = 'serv'; continue; }
      sec = 'ing'; out.ing.push({ name: `【${t.replace(/^[（(]|[)）]$/g, '')}】`, amt: '' }); continue;
    }
    s = s.replace(BULLET, '').trim();
    if (sec === 'time'){ out.time = out.time || s.replace(/^.*?[：:]\s*/, ''); continue; }
    if (sec === 'serv'){ out.servText = out.servText || s; continue; }
    if (/^材料[（(](.+)[)）]$/.test(s)){ out.servText = s.match(/[（(](.+)[)）]/)[1]; continue; }
    if (/^\d+\s*人(分|前)$/.test(s)){ out.servText = s; continue; }
    const x = splitIng(s); if (x) out.ing.push(x);
  }
  return out;
}

/** 作り方の文章 → 手順の配列。見出しは次の手順の頭に【】で付ける */
function cleanSteps(text){
  const ls = lines(text).filter(s => !isSep(s));
  const numbered = ls.some(s => NUM.test(s));
  const steps = [];
  let pending = '', skipping = false, cur = null;
  const start = body => { cur = (pending ? `【${pending}】` : '') + body; pending = ''; steps.push(cur); };
  const append = body => { if (cur === null || pending) start(body); else steps[steps.length - 1] = cur = cur + ' ' + body; };
  // 記号の付いていない短い行は、すぐ後に番号付きの手順・箇条書き・別の見出しが続くときだけ見出しとみなす
  const plainCand = s => !NUM.test(s) && !BULLET.test(s) && !/^[※→（(]/.test(s) && s.length <= 14
    && !/[。、：:]$|。/.test(s) && !/[にをでがとはへ]$/.test(s);
  const isHeadAt = i => {
    const s = ls[i]; if (s === undefined) return false;
    if (headText(s) !== null) return true;
    if (!plainCand(s)) return false;
    const nx = ls[i + 1];
    return nx !== undefined && (NUM.test(nx) || BULLET.test(nx) || isHeadAt(i + 1));
  };
  for (let i = 0; i < ls.length; i++){
    const s = ls[i];
    let h = headText(s);
    if (h === null && isHeadAt(i)) h = s;
    if (h !== null){
      h = h.replace(/^作り方】?$/, '').trim();
      if (/^材料/.test(h)){ skipping = true; continue; }
      skipping = false;
      if (h === '作り方' || h === '') continue;
      pending = h; continue;
    }
    if (skipping) continue;
    if (/^作り方】?$/.test(s)) continue;
    const body = s.replace(NUM, '').replace(BULLET, '').trim();
    if (!body) continue;
    if (numbered && NUM.test(s)) start(body);
    else if (numbered) append(body);
    else start(body);
  }
  return steps;
}

// 投稿者のお礼・宣伝だけの手順は落とす
const PROMO = /https?:\/\/|レシピ\s*ID|つくれぽ|れぽ|話題入り|話題のレシピ|人気検索|で検索|殿堂入り/;

function servingsOf(...texts){
  for (const t of texts){ const n = servingsFrom_(t); if (n) return n; }
  if (texts.some(t => /\d+\s*(台|本|個|枚|尾|皿)分/.test(String(t || '')))) return 1;
  return 2;
}
const minToText = t => { const m = String(t || '').match(/(\d+)\s*min/); return m ? m[1] + '分' : String(t || '').trim(); };
const SITE = u => /delishkitchen/.test(u) ? 'デリッシュキッチン' : /kurashiru/.test(u) ? 'クラシル' : /cookpad/.test(u) ? 'クックパッド'
  : /oceans-nadia/.test(u) ? 'Nadia' : (u.match(/^https?:\/\/(?:www\.)?([^/]+)/) || [])[1] || 'Webサイト';

const files = fs.readdirSync(rawDir);
const papr = files.map(f => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(rawDir, f))).toString('utf8')));
// 番号は「読み込んだ順」。元ページのHTMLもこの番号で保存しておく
const out = [];
papr.forEach((p, i) => {
  const n = i + 1;
  const name = String(p.name || '').trim();
  if (skip.includes(name)) return;
  const pageFile = path.join(pageDir, n + '.html');
  let ing = [], steps = [], time = minToText(p.total_time || p.cook_time), servText = p.servings || '', how = 'パプリカの文章';
  let photoUrl = '';
  if (p.source_url && fs.existsSync(pageFile)){
    const d = parseRecipePage_(fs.readFileSync(pageFile, 'utf8'), p.source_url);
    if (d.ingredients.length && d.steps.length){
      ing = d.ingredients.map(splitIng).filter(Boolean);
      steps = d.steps.filter(s => !PROMO.test(s));
      time = d.time || time;
      servText = d.servings ? d.servings + '人分' : servText;
      photoUrl = d.image || '';
      how = '元ページ';
    }
  }
  if (how !== '元ページ'){
    let ingText = p.ingredients, stepText = p.directions;
    if (!String(ingText).trim() && !String(stepText).trim() && /【材料】/.test(p.description || '')){
      const d = String(p.description);
      const a = d.indexOf('【材料】'), b = d.indexOf('【作り方】');
      const sv = d.match(/【分量】\s*\n([^\n]+)/);
      if (sv) servText = sv[1];
      ingText = d.slice(a, b < 0 ? undefined : b);
      stepText = b < 0 ? '' : d.slice(b);
    }
    const c = cleanIngredients(ingText);
    ing = c.ing; steps = cleanSteps(stepText).filter(s => !PROMO.test(s));
    time = time || c.time; servText = servText || c.servText;
  }
  const title = name || '（名前なし）';
  // 写真：photo_data は 280px の小さな見本なので、大きい写真（photos）があればそちら。
  // どれが完成写真かは --photo 10=2 のように番号で指定できる（指定がなければ1枚目）
  const big = p.photos || [];
  const want = PHOTO_PICK[n] ? big.find(x => String(x.name) === PHOTO_PICK[n]) : big[0];
  const photo = want && want.data ? 'data:image/jpeg;base64,' + want.data
    : p.photo_data ? 'data:image/jpeg;base64,' + p.photo_data : '';
  const tags = (p.categories || []).map(c => c === '🐓' ? '鶏肉' : c).filter(Boolean);
  out.push({
    n, how,
    rec: {
      id: 'pap-' + String(p.uid || n).replace(/[^0-9a-z]/gi, '').slice(0, 10).toLowerCase(),
      title, cat: guessCat(title), servings: servingsOf(servText), time,
      tags, wine: false, fav: false,
      src: p.source_url ? { type: 'site', label: SITE(p.source_url), url: p.source_url } : { type: 'manual', label: 'パプリカ', url: '' },
      ing, steps, photoId: '', created: String(p.created || '').slice(0, 19), updated: '',
    },
    // 元ページの写真（大きい）を先に試し、だめならパプリカの写真を使う
    photo, photoUrl,
  });
});
fs.writeFileSync(outFile, JSON.stringify(out));
for (const o of out){
  const r = o.rec;
  console.log(`${String(o.n).padStart(2)} ${o.how === '元ページ' ? '元' : 'パ'} | ${r.title.slice(0, 26)} | ${r.cat} | ${r.servings}人 | ${r.time || '-'} | 材料${r.ing.length} 手順${r.steps.length} | 写真${o.photoUrl ? '元' : o.photo ? 'パ' : '無'} | ${r.tags.join('、')}`);
}
