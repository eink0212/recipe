/**
 * レシピ帳 — Google側のプログラム
 * iPhoneのアプリから呼ばれて、スプレッドシート（レシピ）とドライブ（写真）を読み書きする。
 *
 * 最初の設定：
 *   1. このプログラムをウェブアプリとして公開する
 *   2. 公開URLをパソコンで開く → 接続用のQRコードが出る（シート・フォルダもこのとき自動で作られる）
 *   3. iPhoneのカメラでQRを読む → 手順どおりにアプリへ貼り付け
 * 接続コードをもう一度出したいとき：エディタで showConnectionCode を実行（ログに出る）か、
 *   reopenConnection を実行してから公開URLを開く。
 */

const APP_URL = 'https://eink0212.github.io/recipe/'; // アプリ本体の置き場所（GitHub Pages）
const SHEET_NAME = 'レシピ';
const TRASH_SHEET = '削除';
const HEAD = ['ID', '料理名', 'カテゴリ', '何人分', '時間', 'タグ', 'ワイン会', 'お気に入り',
  '元の種類', '元の名前', '元のURL', '材料', '作り方', '写真ID', '作成日', '更新日'];

const PROPS = PropertiesService.getScriptProperties();

/* ================= 入口 ================= */

function doGet() {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureSetup_();
    const connected = PROPS.getProperty('CONNECTED') === 'yes';
    const tpl = HtmlService.createTemplateFromFile('Setup');
    tpl.connected = connected;
    tpl.code = connected ? '' : connectionCode_();
    tpl.appUrl = APP_URL;
    tpl.sheetUrl = SpreadsheetApp.openById(PROPS.getProperty('SHEET_ID')).getUrl();
    return tpl.evaluate()
      .setTitle('レシピ帳の接続')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  } finally {
    lock.releaseLock();
  }
}

function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return out_({ ok: false, error: '送られてきた内容を読めませんでした' });
  }
  const key = PROPS.getProperty('KEY');
  if (!key || req.key !== key) return out_({ ok: false, error: '接続コードが違います。設定し直してください', auth: true });

  try {
    switch (req.action) {
      case 'ping':
        PROPS.setProperty('CONNECTED', 'yes');
        return out_({ ok: true });
      case 'list':
        return out_({ ok: true, recipes: listRecipes_(), sheetUrl: sheet_().getParent().getUrl() });
      case 'save':
        return withLock_(() => out_({ ok: true, recipe: saveRecipe_(req.recipe, req.photo, req.photoUrl) }));
      case 'delete':
        return withLock_(() => { deleteRecipe_(req.id); return out_({ ok: true }); });
      case 'photo':
        return out_({ ok: true, photo: getPhoto_(req.id) });
      case 'import':
        return out_({ ok: true, draft: importFromUrl_(req.url) });
      default:
        return out_({ ok: false, error: '知らない操作です: ' + req.action });
    }
  } catch (err) {
    console.error(err && err.stack || err);
    return out_({ ok: false, error: String((err && err.message) || err) });
  }
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ================= 初期設定 ================= */

function ensureSetup_() {
  if (!PROPS.getProperty('KEY')) {
    PROPS.setProperty('KEY', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8));
  }
  let folder;
  const folderId = PROPS.getProperty('FOLDER_ID');
  if (folderId) {
    folder = DriveApp.getFolderById(folderId);
  } else {
    folder = DriveApp.createFolder('レシピ帳');
    PROPS.setProperty('FOLDER_ID', folder.getId());
  }
  if (!PROPS.getProperty('PHOTO_FOLDER_ID')) {
    PROPS.setProperty('PHOTO_FOLDER_ID', folder.createFolder('写真').getId());
  }
  if (!PROPS.getProperty('TRASH_FOLDER_ID')) {
    PROPS.setProperty('TRASH_FOLDER_ID', folder.createFolder('削除').getId());
  }
  if (!PROPS.getProperty('SHEET_ID')) {
    const ss = SpreadsheetApp.create('レシピ帳');
    DriveApp.getFileById(ss.getId()).moveTo(folder);
    const sh = ss.getSheets()[0];
    sh.setName(SHEET_NAME);
    prepareSheet_(sh);
    const tr = ss.insertSheet(TRASH_SHEET);
    prepareSheet_(tr);
    PROPS.setProperty('SHEET_ID', ss.getId());
  }
}

function prepareSheet_(sh) {
  sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]).setFontWeight('bold').setBackground('#F4F2EE');
  sh.setFrozenRows(1);
  // すべて文字として扱う（「1/2」が日付になる等を防ぐ）
  sh.getRange(1, 1, sh.getMaxRows(), HEAD.length).setNumberFormat('@');
  sh.setColumnWidth(2, 220);
  sh.setColumnWidth(12, 260);
  sh.setColumnWidth(13, 360);
  sh.getRange(2, 12, sh.getMaxRows() - 1, 2).setWrap(true);
}

function connectionCode_() {
  const url = ScriptApp.getService().getUrl();
  return Utilities.base64EncodeWebSafe(JSON.stringify({ u: url, k: PROPS.getProperty('KEY') }));
}

/** エディタから実行：接続コードをログに出す */
function showConnectionCode() {
  ensureSetup_();
  console.log('接続コード: ' + connectionCode_());
  console.log('アプリで開くURL: ' + APP_URL + '#connect=' + connectionCode_());
}

/** エディタから実行：公開URLを開いたときに、もう一度QRコードを出すようにする */
function reopenConnection() {
  PROPS.deleteProperty('CONNECTED');
  console.log('公開URLを開くと、もう一度QRコードが出ます。');
}

/** エディタから実行：合言葉を作り直す（古い接続はすべて使えなくなる） */
function renewKey() {
  PROPS.deleteProperty('KEY');
  PROPS.deleteProperty('CONNECTED');
  ensureSetup_();
  console.log('合言葉を作り直しました。公開URLを開いて、もう一度つないでください。');
}

/**
 * エディタから実行：ドライブの「レシピ帳」フォルダに置いた「レシピ取り込み….json」をまとめて入れる。
 * 中身は [{ rec: レシピ, photo: 'data:image/…' または '', photoUrl: '' }, …]（tools/paprika-convert.js が作る）。
 * すでに同じIDの行があるものは飛ばすので、途中で止まっても、もう一度実行すれば続きから入る。
 * 全部入ったら、JSONファイルは「削除」フォルダへ移す。
 */
function importRecipesFromDrive() {
  ensureSetup_();
  const folder = DriveApp.getFolderById(PROPS.getProperty('FOLDER_ID'));
  let file = null;
  const it = folder.getFiles();
  while (it.hasNext()) {
    const f = it.next();
    if (/^レシピ取り込み.*\.json$/.test(f.getName()) && (!file || f.getLastUpdated() > file.getLastUpdated())) file = f;
  }
  if (!file) throw new Error('ドライブの「レシピ帳」フォルダに「レシピ取り込み….json」が見つかりません');
  const list = JSON.parse(file.getBlob().getDataAsString('UTF-8'));
  const started = Date.now();
  let added = 0, skipped = 0, failed = 0;
  for (const o of list) {
    if (Date.now() - started > 5 * 60 * 1000) break; // 6分の時間制限の手前で止める
    const rec = o && o.rec;
    if (!rec || !rec.id) { failed++; continue; }
    if (findRow_(sheet_(), rec.id) > 0) { skipped++; continue; }
    try {
      // 写真：元ページの大きい写真を先に試し、取れなければファイルに入っている写真
      let pid = '';
      if (o.photoUrl) pid = savePhotoFromUrl_(rec.id, o.photoUrl) || '';
      if (!pid && o.photo) pid = savePhotoFromDataUrl_(rec.id, o.photo);
      withLock_(() => saveRecipe_(Object.assign({}, rec, { photoId: pid }), '', ''));
      added++;
    } catch (err) {
      failed++;
      console.log('入れられなかった: ' + rec.title + '（' + err.message + '）');
    }
  }
  const rest = list.length - added - skipped - failed;
  console.log('入れた: ' + added + '件 / すでにあった: ' + skipped + '件 / 失敗: ' + failed + '件 / 残り: ' + rest + '件');
  if (rest > 0) console.log('時間切れで止めました。もう一度「実行」を押すと続きから入ります。');
  else if (!failed) {
    file.moveTo(DriveApp.getFolderById(PROPS.getProperty('TRASH_FOLDER_ID')));
    console.log('全部入りました。取り込みファイルは「削除」フォルダへ移しました。iPhoneのアプリを開き直すと出てきます。');
  }
}

/* ================= シート ================= */

function sheet_() {
  return SpreadsheetApp.openById(PROPS.getProperty('SHEET_ID')).getSheetByName(SHEET_NAME);
}
function trashSheet_() {
  return SpreadsheetApp.openById(PROPS.getProperty('SHEET_ID')).getSheetByName(TRASH_SHEET);
}

function listRecipes_() {
  const sh = sheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  const rows = sh.getRange(2, 1, last - 1, HEAD.length).getDisplayValues();
  return rows.filter(r => r[0] && r[1]).map(rowToRecipe_);
}

function rowToRecipe_(r) {
  const yes = v => /^(○|〇|◯|はい|yes|true|1|✓)$/i.test(String(v).trim());
  return {
    id: r[0],
    title: r[1],
    cat: r[2] || 'その他',
    servings: Math.max(1, parseInt(r[3], 10) || 2),
    time: r[4],
    tags: String(r[5] || '').split(/[、,，]/).map(s => s.trim()).filter(Boolean),
    wine: yes(r[6]),
    fav: yes(r[7]),
    src: { type: r[8] || 'manual', label: r[9] || '手入力', url: r[10] || '' },
    ing: String(r[11] || '').split('\n').map(s => s.trim()).filter(Boolean).map(line => {
      const i = line.indexOf('｜');
      return i < 0 ? { name: line, amt: '' } : { name: line.slice(0, i).trim(), amt: line.slice(i + 1).trim() };
    }),
    steps: String(r[12] || '').split('\n').map(s => s.trim()).filter(Boolean),
    photoId: r[13] || '',
    created: r[14] || '',
    updated: r[15] || '',
  };
}

function recipeToRow_(x) {
  const clean = s => String(s == null ? '' : s).replace(/[\r\n]+/g, ' ').trim();
  return [
    x.id, clean(x.title), clean(x.cat), String(x.servings || 2), clean(x.time),
    (x.tags || []).map(clean).join('、'), x.wine ? '○' : '', x.fav ? '○' : '',
    clean(x.src && x.src.type), clean(x.src && x.src.label), clean(x.src && x.src.url),
    (x.ing || []).map(i => clean(i.name) + (i.amt ? '｜' + clean(i.amt) : '')).join('\n'),
    (x.steps || []).map(clean).filter(Boolean).join('\n'),
    x.photoId || '', x.created || '', x.updated || '',
  ];
}

function findRow_(sh, id) {
  const last = sh.getLastRow();
  if (last < 2) return -1;
  const ids = sh.getRange(2, 1, last - 1, 1).getDisplayValues();
  for (let i = 0; i < ids.length; i++) if (ids[i][0] === id) return i + 2;
  return -1;
}

function now_() {
  return Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss');
}

function saveRecipe_(rec, photoDataUrl, photoUrl) {
  if (!rec || !rec.id || !rec.title) throw new Error('料理名がありません');
  const sh = sheet_();
  const row = findRow_(sh, rec.id);
  const old = row > 0 ? rowToRecipe_(sh.getRange(row, 1, 1, HEAD.length).getDisplayValues()[0]) : null;

  let photoId = String(rec.photoId || '');
  if (/^local-/.test(photoId)) photoId = '';
  if (photoDataUrl) photoId = savePhotoFromDataUrl_(rec.id, photoDataUrl);
  else if (photoUrl) photoId = savePhotoFromUrl_(rec.id, photoUrl) || photoId;
  if (old && old.photoId && old.photoId !== photoId) movePhotoToTrash_(old.photoId);

  const out = Object.assign({}, rec, {
    photoId: photoId,
    created: (old && old.created) || rec.created || now_(),
    updated: now_(),
  });
  const values = [recipeToRow_(out)];
  if (row > 0) sh.getRange(row, 1, 1, HEAD.length).setValues(values);
  else sh.getRange(sh.getLastRow() + 1, 1, 1, HEAD.length).setValues(values);
  return rowToRecipe_(recipeToRow_(out));
}

function deleteRecipe_(id) {
  const sh = sheet_();
  const row = findRow_(sh, id);
  if (row < 0) return;
  const values = sh.getRange(row, 1, 1, HEAD.length).getValues();
  const tr = trashSheet_();
  tr.getRange(tr.getLastRow() + 1, 1, 1, HEAD.length).setValues(values);
  sh.deleteRow(row);
  const photoId = String(values[0][13] || '');
  if (photoId) movePhotoToTrash_(photoId);
}

/* ================= 写真 ================= */

function savePhotoFromDataUrl_(id, dataUrl) {
  const m = String(dataUrl).match(/^data:(image\/[\w.+-]+);base64,(.+)$/);
  if (!m) throw new Error('写真の形式を読めませんでした');
  const ext = m[1] === 'image/png' ? 'png' : 'jpg';
  const blob = Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], id + '.' + ext);
  return DriveApp.getFolderById(PROPS.getProperty('PHOTO_FOLDER_ID')).createFile(blob).getId();
}

function savePhotoFromUrl_(id, url) {
  try {
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true, headers: { 'User-Agent': UA_ } });
    if (res.getResponseCode() >= 400) return '';
    const blob = res.getBlob();
    const type = blob.getContentType() || '';
    if (!/^image\//.test(type)) return '';
    blob.setName(id + (type === 'image/png' ? '.png' : type === 'image/webp' ? '.webp' : '.jpg'));
    return DriveApp.getFolderById(PROPS.getProperty('PHOTO_FOLDER_ID')).createFile(blob).getId();
  } catch (err) {
    console.warn('写真を取れませんでした: ' + url + ' ' + err);
    return '';
  }
}

function movePhotoToTrash_(photoId) {
  try {
    DriveApp.getFileById(photoId).moveTo(DriveApp.getFolderById(PROPS.getProperty('TRASH_FOLDER_ID')));
  } catch (err) {
    console.warn('古い写真を移動できませんでした: ' + photoId + ' ' + err);
  }
}

function getPhoto_(photoId) {
  if (!photoId) throw new Error('写真がありません');
  // まずは小さめの画像（幅1000px）をもらう。だめなら元の画像。
  try {
    const res = UrlFetchApp.fetch('https://drive.google.com/thumbnail?sz=w1000&id=' + encodeURIComponent(photoId), {
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true, followRedirects: true,
    });
    const b = res.getBlob();
    if (res.getResponseCode() === 200 && /^image\//.test(b.getContentType() || '')) {
      return { type: b.getContentType(), data: Utilities.base64Encode(b.getBytes()) };
    }
  } catch (err) { /* 元の画像にする */ }
  const blob = DriveApp.getFileById(photoId).getBlob();
  return { type: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) };
}
