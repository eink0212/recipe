/**
 * URLからの取り込み。
 * レシピサイト：ページに埋め込まれている「レシピ情報」（schema.org の Recipe）を読む。
 * YouTube：動画の説明文を返す（アプリ側で「材料」「作り方」に振り分ける）。
 * Instagram：読めるときだけ説明文を返す（読めなければ文章の貼り付けを案内）。
 *
 * 下の parse 系の関数は Google 専用の機能を使っていないので、パソコンでも試験できる。
 */

const UA_ = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

function importFromUrl_(url) {
  url = String(url || '').trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('「https://」から始まるURLを貼ってください');
  const yt = youtubeId_(url);
  if (yt) return importYoutube_(url, yt);

  const res = UrlFetchApp.fetch(url, {
    muteHttpExceptions: true, followRedirects: true,
    headers: { 'User-Agent': UA_, 'Accept-Language': 'ja,en;q=0.8' },
  });
  const code = res.getResponseCode();
  if (code >= 400) throw new Error('ページを開けませんでした（' + code + '）。URLを確かめてください');
  const draft = parseRecipePage_(res.getContentText('UTF-8'), url);
  if (/instagram\.com/i.test(url) && !draft.rawText && !draft.ingredients.length) {
    throw new Error('Instagramはこの方法では読めませんでした。投稿の説明文をコピーして「文章を貼る」から入れてください');
  }
  return draft;
}

function importYoutube_(url, id) {
  const draft = { title: '', servings: 0, time: '', ingredients: [], steps: [], image: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg', category: '', rawText: '', site: 'YouTube', url: url };
  try {
    const o = UrlFetchApp.fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id), { muteHttpExceptions: true });
    if (o.getResponseCode() === 200) draft.title = JSON.parse(o.getContentText()).title || '';
  } catch (err) { /* 題名なしで続ける */ }
  try {
    const page = UrlFetchApp.fetch('https://www.youtube.com/watch?v=' + id + '&hl=ja', {
      muteHttpExceptions: true, headers: { 'Accept-Language': 'ja', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36' },
    }).getContentText('UTF-8');
    draft.rawText = youtubeDescription_(page);
    if (!draft.title) draft.title = metaContent_(page, 'og:title');
  } catch (err) { /* 説明文なし */ }
  return draft;
}

/* ---------- ここから下はパソコンでも試験できる ---------- */

function youtubeId_(url) {
  const m = String(url).match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})/i);
  return m ? m[1] : '';
}

function youtubeDescription_(html) {
  const m = html.match(/"shortDescription":"((?:[^"\\]|\\.)*)"/);
  if (!m) return '';
  try { return JSON.parse('"' + m[1] + '"'); } catch (err) { return ''; }
}

function decodeEntities_(s) {
  return String(s == null ? '' : s)
    .replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .trim();
}

function metaContent_(html, prop) {
  const re1 = new RegExp('<meta[^>]+(?:property|name)=["\']' + prop.replace(/[.:]/g, '\\$&') + '["\'][^>]*content=["\']([^"\']*)["\']', 'i');
  const re2 = new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:property|name)=["\']' + prop.replace(/[.:]/g, '\\$&') + '["\']', 'i');
  const m = html.match(re1) || html.match(re2);
  return m ? decodeEntities_(m[1]) : '';
}

function findRecipeNode_(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const n of node) { const r = findRecipeNode_(n); if (r) return r; }
    return null;
  }
  const t = node['@type'];
  if (t === 'Recipe' || (Array.isArray(t) && t.indexOf('Recipe') >= 0)) return node;
  if (node['@graph']) return findRecipeNode_(node['@graph']);
  if (node.mainEntity) return findRecipeNode_(node.mainEntity);
  return null;
}

function isoDuration_(s) {
  const m = String(s || '').match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i);
  if (!m) return '';
  const min = (+(m[1] || 0)) * 1440 + (+(m[2] || 0)) * 60 + (+(m[3] || 0));
  if (!min) return '';
  const h = Math.floor(min / 60), mm = min % 60;
  return (h ? h + '時間' : '') + (mm ? mm + '分' : '');
}

function firstImage_(img) {
  if (!img) return '';
  if (typeof img === 'string') return img;
  if (Array.isArray(img)) { for (const i of img) { const u = firstImage_(i); if (u) return u; } return ''; }
  return img.url || img.contentUrl || '';
}

function flattenSteps_(ins) {
  const out = [];
  // 1つの手順の中の改行は空白にする（手順として区切られた物だけを別の手順にする）
  const one = s => { s = decodeEntities_(s).split(/\n+/).map(t => t.trim()).filter(Boolean).join(' '); if (s) out.push(s); };
  const walk = n => {
    if (!n) return;
    if (typeof n === 'string') { decodeEntities_(n).split(/\n+/).map(s => s.trim()).filter(Boolean).forEach(s => out.push(s)); return; }
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (n.itemListElement) { walk(n.itemListElement); return; }
    if (n.text) { one(n.text); return; }
    if (n.name) one(n.name);
  };
  walk(ins);
  return out.map(s => s.replace(/^\d+[.．、)）]\s*/, ''));
}

function parseRecipePage_(html, url) {
  const draft = { title: '', servings: 0, time: '', ingredients: [], steps: [], image: '', category: '', rawText: '', site: siteName_(url), url: url };
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m, recipe = null, groups = null;
  while ((m = re.exec(html)) && !recipe) {
    try { const j = JSON.parse(m[1].trim()); recipe = findRecipeNode_(j); if (recipe) groups = findIngredientGroups_(j); } catch (err) { /* 壊れたブロックは飛ばす */ }
  }
  if (recipe) {
    draft.title = decodeEntities_(recipe.name);
    const y = Array.isArray(recipe.recipeYield) ? recipe.recipeYield.join(' ') : String(recipe.recipeYield || '');
    draft.servings = servingsFrom_(y);
    draft.time = isoDuration_(recipe.totalTime) || isoDuration_(recipe.cookTime) || '';
    draft.ingredients = (recipe.recipeIngredient || recipe.ingredients || []).map(decodeEntities_).filter(Boolean);
    if (groups) draft.ingredients = addGroupHeads_(draft.ingredients, groups);
    draft.steps = flattenSteps_(recipe.recipeInstructions);
    // 「コツ・ポイント」（クックパッド等）は最後の手順として残す
    const tip = [].concat(recipe.howToTip || []).map(t => typeof t === 'string' ? t : (t && (t.text || t.name)) || '')
      .map(t => decodeEntities_(t).split(/\n+/).map(s => s.trim()).filter(Boolean).join(' ')).filter(Boolean).join(' ');
    if (tip) draft.steps.push('【コツ・ポイント】' + tip);
    draft.image = firstImage_(recipe.image);
    draft.category = [].concat(recipe.recipeCategory || []).join(' ');
  }
  if (!draft.title) draft.title = metaContent_(html, 'og:title') || decodeEntities_((html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '');
  if (!draft.image) draft.image = metaContent_(html, 'og:image');
  // クックパッドは「【A】」「下味」などの見出しが一覧データに入っていないので、画面の材料表から読み直す
  if (/cookpad\./i.test(url)) { const ci = cookpadIngredients_(html); if (ci.length) draft.ingredients = ci; }
  // クラシルは「(A)しょうゆ」の(A)が一覧データから抜けているので、ページ内のデータから読み直す
  if (/kurashiru\./i.test(url)) { const ki = kurashiruIngredients_(html); if (ki.length >= draft.ingredients.length) draft.ingredients = ki; }
  // クックパッドの共有用画像（ロゴと料理名入り）は使わず、ページ内の料理写真に差し替える
  if (/og-image\.cookpad\.com/.test(draft.image)) draft.image = cookpadPhoto_(html) || draft.image;
  if (!draft.ingredients.length && !draft.steps.length) draft.rawText = metaContent_(html, 'og:description') || metaContent_(html, 'description');
  draft.title = draft.title.replace(/\s*[|｜]\s*[^|｜]*$/, '').trim();
  return draft;
}

// 「2人分」「3〜4人前」「2 servings」「4」→ 人数。「15cmスクエア型1台分」のように人数でないものは 0（＝わからない）
function servingsFrom_(text) {
  const s = String(text || '').replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  const m = s.match(/(\d+)\s*(?:[〜~～-]\s*\d+\s*)?(?:人|名|serving)/i) || s.match(/^\s*(\d+)\s*$/);
  return m ? +m[1] : 0;
}

function cookpadPhoto_(html) {
  // 「メイン-写真」の名前の付いた画像のうち、いちばん大きいjpg
  const re = /https:\/\/img-global-jp\.cpcdn\.com\/recipes\/([0-9a-z]+)\/(\d+)x\d+[^\/"'\s]*\/[^"'\s)]*%E3%83%A1%E3%82%A4%E3%83%B3-%E5%86%99%E7%9C%9F\.jpg/g;
  let m, id = '', best = '', bw = 0;
  while ((m = re.exec(html))) {
    if (!id) id = m[1];
    if (m[1] === id && +m[2] > bw) { bw = +m[2]; best = m[0]; }
  }
  return best;
}

// デリッシュキッチン等：材料のまとまり（「☆焦がしねぎだれ」など）が別の一覧で付いていることがある
function findIngredientGroups_(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) { for (const n of node) { const r = findIngredientGroups_(n); if (r) return r; } return null; }
  if (node['@graph']) return findIngredientGroups_(node['@graph']);
  const list = node.itemListElement;
  if (node['@type'] === 'ItemList' && Array.isArray(list) && list.length && list.every(g => g && g.name && Array.isArray(g.itemListElement))) {
    return list.map(g => ({ name: decodeEntities_(g.name), items: g.itemListElement.map(x => decodeEntities_(typeof x === 'string' ? x : (x && (x.name || x.text)) || '')) }));
  }
  return null;
}
// まとまりの材料が並んでいる所の前に、見出しの行「【名前】」を入れる
function addGroupHeads_(ings, groups) {
  const out = ings.slice();
  let from = 0;
  groups.forEach(g => {
    if (!g.items.length || !g.name || g.name === '材料') return;
    for (let i = from; i + g.items.length <= out.length; i++) {
      if (g.items.every((x, k) => out[i + k] === x)) {
        out.splice(i, 0, '【' + g.name.replace(/^【|】$/g, '') + '】');
        from = i + 1 + g.items.length;
        return;
      }
    }
  });
  return out;
}

function kurashiruIngredients_(html) {
  const s = html.replace(/\\"/g, '"');
  const re = /"id":(\d+),"type":"ingredients"[^{}]*?"name":"([^"]*)"[^{}]*?"quantity-amount":"([^"]*)"/g;
  const u = t => t.replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  const out = [], seen = {};
  let m;
  while ((m = re.exec(s))) {
    if (seen[m[1]]) break; // 同じ一覧がページ内に何度も出てくるので、最初の1回分だけ
    seen[m[1]] = 1;
    const name = u(m[2]).trim(), amt = u(m[3]).trim();
    if (name) out.push(amt ? name + '｜' + amt : name);
  }
  return out;
}

// クックパッドの材料表 →「名前｜分量」の行と、見出しの行「【下味】」
function cookpadIngredients_(html) {
  const re = /<li id="ingredient_\d+"[^>]*class="([^"]*)"[^>]*>([\s\S]*?)<\/li>/g;
  const out = [];
  let m;
  while ((m = re.exec(html))) {
    const name = decodeEntities_((m[2].match(/<span[^>]*>([\s\S]*?)<\/span>/) || [])[1] || '').replace(/\s+/g, ' ').trim();
    const amt = decodeEntities_((m[2].match(/<bdi[^>]*>([\s\S]*?)<\/bdi>/) || [])[1] || '').replace(/\s+/g, ' ').trim();
    if (/(^|\s)headline(\s|$)/.test(m[1])) {
      const h = name.replace(/^【|】$/g, '').replace(/[↓：:]+$/, '').trim();
      if (h && h !== '材料') out.push('【' + h + '】');
    } else if (name) out.push(amt ? name + '｜' + amt : name);
  }
  return out;
}

function siteName_(url) {
  const u = String(url).toLowerCase();
  if (/delishkitchen/.test(u)) return 'デリッシュキッチン';
  if (/kurashiru/.test(u)) return 'クラシル';
  if (/cookpad/.test(u)) return 'クックパッド';
  if (/instagram\.com/.test(u)) return 'Instagram';
  if (/tiktok\.com/.test(u)) return 'TikTok';
  const m = u.match(/^https?:\/\/(?:www\.)?([^/]+)/);
  return m ? m[1] : 'Webサイト';
}

if (typeof module !== 'undefined') {
  module.exports = { parseRecipePage_, youtubeId_, youtubeDescription_, isoDuration_, siteName_, servingsFrom_ };
}
