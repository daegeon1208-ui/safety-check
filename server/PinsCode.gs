/**
 * 도면 하자 핀 앱 공유 서버 (Google Apps Script)
 * - 도면·핀 목록: 구글 시트 「도면 하자 핀」 (시트 '도면', '핀')
 * - 도면 PDF·사진: 구글 드라이브 「도면 하자 핀」 폴더 (도면/, 사진/<도면 이름>/)
 * 같은 웹 앱 URL·PIN을 넣은 휴대폰끼리 같은 도면과 핀을 함께 보고 고친다.
 *
 * 설치: script.google.com → 새 프로젝트 → 이 코드 붙여넣기 → 아래 PIN 바꾸기 → 저장
 *      → 위쪽 함수 선택에서 setup 실행(권한 승인)
 *      → 배포 > 새 배포 > 유형: 웹 앱, 실행: 나, 액세스 권한: 모든 사용자 → 배포 → 웹 앱 URL 복사
 *      → 앱의 '구글 공유'에 URL과 PIN 입력
 * 자동 업데이트: 이 코드 대신 server/PinsLoader.gs 를 붙여넣어 두면, GitHub의 이 파일을 읽어 실행하므로
 *   서버 코드가 바뀌어도 다시 붙여넣거나 재배포할 필요가 없다.
 *
 * 사람별 비밀번호: 앱에서 이름과 비밀번호를 처음 넣으면 시트 '사용자'에 등록된다(비밀번호는 암호화해서 저장).
 *   - 맨 처음 등록한 사람이 관리자가 된다. 관리자를 바꾸려면 '사용자' 시트의 admin 칸에 true / false 를 적는다.
 *   - 두 번째 사람부터는 관리자가 앱 › 설정 › 사용자 관리에서 승인해야 로그인된다 (4.85).
 *   - 비밀번호를 잊으면 관리자가 앱 › 설정 › 사용자 관리에서 초기화한다.
 *   - 도면 쪽마다 이름(예: 지하 4층)을 붙이면 사진대지의 위치에 함께 나온다.
 *   - 다른 사람의 핀은 관리자만 고치거나 지울 수 있다. 다른 사람은 조치완료(되돌리기 포함)만 할 수 있고,
 *     완료를 누른 사람 이름과 시각이 저장된다.
 *   - 도면마다 원래 파일 종류(PDF·DWG)가 저장되어 앱 목록에 표시된다.
 *   - 핀 번호는 도면 안에서 팀마다 따로 매긴다(공1, 안1 …). 팀을 바꾼 핀은 그 팀의 번호로 바뀐다.
 *   - 핀마다 팀(공사·안전·품질·전기·설비)이 저장되고, 앱에서 팀별 색으로 보인다. 사진마다 대표 사진(★) 표시가 저장된다.
 *   - 협업 요청: 도면을 올린 사람·관리자가 보내고, 받은 사람이 수락하면 잠긴 도면도 비밀번호 없이 연다.
 *     요청과 '내 핀이 조치완료됨' 알림은 시트 '알림'에 쌓인다.
 *   - 도면 비밀번호: 도면을 올린 사람(또는 관리자)이 도면마다 비밀번호를 걸 수 있다(암호화해서 '도면' 시트에 저장).
 *     잠긴 도면은 비밀번호를 넣어야 파일과 핀을 받는다. 도면을 올린 사람과 관리자는 비밀번호 없이 연다.
 *     비밀번호를 잊으면 관리자가 앱에서 새로 걸거나 해제한다.
 */
const PIN = '';   // ← 처음 설치할 때 팀 PIN(6자 이상)을 적는다. 이 저장소는 공개라서 실제 PIN을 여기에 올리지 않는다. 쓰는 중에는 앱 › 설정 › 관리자 › 'PIN 바꾸기'

const SS_NAME = '도면 하자 핀';
const ROOT_NAME = '도면 하자 핀';
const D_COLS = ['id', 'name', 'pages', 'fileId', 'created', 'updated', 'deleted', 'by', 'ver', 'pageNames', 'kind', 'lockSalt', 'lockHash', 'members', 'vendors', 'owner'];   // owner: 개인 도면이면 올린 사람 이름 (그 사람만 보고 받음, 4.41)
const N_COLS = ['id', 'to', 'type', 'from', 'drawingId', 'pinId', 'text', 'created', 'read', 'state'];
const U_COLS = ['name', 'salt', 'hash', 'admin', 'created', 'lastLogin', 'state'];   // state: 'wait' = 가입 승인 대기 (4.85)
const C_COLS = ['id', 'drawingId', 'pinId', 'by', 'text', 'created', 'deleted', 'edited'];
const F_COLS = ['id', 'from', 'kind', 'text', 'created', 'state', 'reply', 'repliedAt', 'repliedBy'];   // 문의·개선사항
const P_COLS = ['id', 'drawingId', 'no', 'page', 'status', 'trade', 'text', 'by', 'editor', 'created', 'updated', 'doneAt', 'deleted', 'data(JSON)'];

function doGet() { return out_({ ok: true, app: 'drawing-pins', time: Date.now() }); }

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents || '{}');
    // 4.85 로그인 토큰이 있으면 PIN 없이, 없으면 PIN(또는 자동 연결 링크의 초대 번호)을 확인한다
    if (req.tok) { req.tokName = tokUser_(req.tok); if (!req.tokName) return out_({ ok: false, error: '로그인이 필요합니다' }); }
    else { req.tokName = ''; const bad = pinCheck_(req); if (bad) return out_({ ok: false, error: bad }); }
    if (req.action === 'drawingFile') { const me = auth_(req); gate_(req.id, me, req); return out_({ ok: true, data: drawingFile_(req.id) }); }   // 읽기만 하는 큰 요청은 잠금 없이
    if (req.action === 'photo') { READ_MEMO = {}; const me = auth_(req); gate_(photoDrawing_(req.id), me, req); const r = photoSized_(req.id, req.size); return out_({ ok: true, data: r.data, sz: r.sz }); }
    if (req.action === 'translate') { auth_(req); return out_({ ok: true, out: translate_(req.texts, req.to) }); }   // 4.76 사람이 쓴 내용(핀·댓글) 번역, 잠금 없이
    if (req.action === 'savePhotos') { const me = auth_(req); gate_(req.drawingId, me, req); return out_({ ok: true, ids: savePhotos_(req, me) }); }   // 사진 저장은 잠금 밖에서 (여러 핀을 동시에 올릴 수 있게, 3.79)
    // 4.72 읽기만 하는 요청은 잠금 없이 바로 처리한다 (8초마다 오는 핀 받기 등이 저장·호출 요청 뒤에 줄 서서 느려지던 것)
    if (READ_ONLY[req.action]) { READ_MEMO = {}; const me = auth_(req); return out_(readOnly_(req, me)); }
    READ_MEMO = null;
    const lock = LockService.getScriptLock(); lock.waitLock(25000);
    try {
      if (req.action === 'login') return out_(Object.assign({ ok: true }, login_(req)));
      const me = auth_(req);
      switch (req.action) {
        case 'ping': ss_(); return out_({ ok: true, time: Date.now(), me: me });
        case 'logout': dropToks_(me.realName || me.name, req.tok); return out_({ ok: true });
        case 'mkInvite': return out_({ ok: true, inv: mkInvite_() });
        case 'setPin': setPin_(req.newPin, me); return out_({ ok: true });
        case 'stopUser': return out_({ ok: true, users: stopUser_(req.name, !!req.stop, me) });
        case 'removeMember': return out_({ ok: true, drawing: removeMember_(req.id, req.name, me) });
        case 'restoreDrawing': return out_({ ok: true, drawing: restoreDrawing_(req.id, me) });
        case 'approveUser': return out_({ ok: true, users: approveUser_(req.name, !!req.ok, me) });
        case 'drawings': return out_({ ok: true, drawings: drawings_(me), notes: notes_(me), settings: settings_(), me: me });
        case 'settings': return out_({ ok: true, settings: settings_() });
        case 'saveSettings': return out_({ ok: true, settings: saveSettings_(req.settings || {}, me) });
        case 'userList': return out_({ ok: true, users: userList_(me) });
        case 'setAdmin': return out_({ ok: true, users: setAdmin_(req.name, !!req.admin, me) });
        case 'resetPw': { const temp = resetPw_(req.name, me); return out_({ ok: true, temp: temp, tok: String(req.name || '').trim() === (me.realName || me.name) ? newTok_(me.realName || me.name) : undefined }); }
        case 'uploadDrawing': return out_({ ok: true, drawing: uploadDrawing_(req.drawing, req.data, me.name) });
        case 'users': return out_({ ok: true, users: users_(me) });
        case 'invite': return out_({ ok: true, sent: invite_(req.id, req.to || [], me), drawing: drawingOut_(rows_('도면').list.find(x => x.id === req.id) || {}) });
        case 'notes': return out_({ ok: true, notes: notes_(me) });
        case 'changePw': if (!req.pw) throw new Error('지금 비밀번호를 넣어 주세요'); changePw_(me, req.newPw); return out_({ ok: true, tok: req.wantTok ? newTok_(me.name) : undefined });
        case 'readNotes': readNotes_(me); return out_({ ok: true });
        case 'pushToken': return out_({ ok: true, n: pushToken_(req.token, !!req.on, req.ua, me) });
        case 'pushTest': return out_({ ok: true, sent: pushTo_(me.name, { type: 'test', from: '핀톡', text: '휴대폰 알림이 잘 옵니다.' }) });
        case 'tourAll': return out_({ ok: true, sent: tourAll_(me) });
        case 'callPin': { gate_(req.drawingId, me, req); const r = callPin_(req, me); return out_({ ok: true, sent: r.sent, outside: r.outside }); }
        case 'suggestInvite': gate_(req.drawingId, me, req); return out_(Object.assign({ ok: true }, suggestInvite_(req, me)));
        case 'feedback': return out_({ ok: true, list: addFeedback_(req.kind, req.text, me) });
        case 'myFeedback': return out_({ ok: true, list: feedbacks_(me, false) });
        case 'feedbackList': return out_({ ok: true, list: feedbacks_(me, true) });
        case 'feedbackReply': return out_({ ok: true, list: replyFeedback_(req.id, req.text, me) });
        case 'delNotes': delNotes_(me, req.ids); return out_({ ok: true, notes: notes_(me) });
        case 'respond': return out_({ ok: true, note: respond_(req.noteId, !!req.accept, me) });
        case 'renameDrawing': gate_(req.id, me, req); owner_(req.id, me); return out_({ ok: true, drawing: patchDrawing_(req.id, { name: req.name }) });
        case 'deleteDrawing': gate_(req.id, me, req); owner_(req.id, me); return out_({ ok: true, drawing: patchDrawing_(req.id, { deleted: true }) });
        case 'replaceDrawingFile': gate_(req.id, me, req); owner_(req.id, me); return out_({ ok: true, drawing: replaceDrawingFile_(req.id, req.data, req.pages, req.map || {}, me, req.names) });
        case 'setPageNames': gate_(req.id, me, req); owner_(req.id, me); return out_({ ok: true, drawing: setPageNames_(req.id, req.names) });
        case 'setVendors': gate_(req.id, me, req); owner_(req.id, me); return out_({ ok: true, drawing: setVendors_(req.id, req.vendors) });
        case 'setPrivate': gate_(req.id, me, req); return out_({ ok: true, drawing: setPrivate_(req.id, !!req.private, me) });
        case 'setKind': gate_(req.id, me, req); return out_({ ok: true, drawing: setKind_(req.id, req.kind, me) });
        case 'unlock': gate_(req.id, me, req); return out_({ ok: true });
        case 'setLock': return out_({ ok: true, drawing: setLock_(req.id, req.lockNew, me) });
        case 'pins': gate_(req.drawingId, me, req); return out_({ ok: true, pins: pins_(req.drawingId), ver: drawingVer_(req.drawingId), comments: comments_(req.drawingId), time: Date.now() });
        case 'addComment': gate_(req.drawingId, me, req); return out_({ ok: true, comments: addComment_(req.drawingId, req.pinId, req.text, me) });
        case 'delComment': return out_({ ok: true, comments: delComment_(req.id, me, req) });
        case 'editComment': return out_({ ok: true, comments: editComment_(req.id, req.text, me, req) });
        case 'savePins': {   // 4.24 핀 여러 개를 한 번에 (사진은 savePhotos 로 먼저 올림)
          const items = (req.items || []).slice(0, 40), outp = [];
          const ok = {}; items.forEach(it => { try { const did = it && it.drawingId; if (!ok[did]) { gate_(did, me, req); ok[did] = 1; } outp.push({ id: it.id, pin: savePin_(it, {}, me) }); } catch (e) { outp.push({ id: it && it.id, error: String(e.message || e) }); } });
          return out_({ ok: true, pins: outp });
        }
        case 'savePin': gate_(req.item && req.item.drawingId, me, req); return out_({ ok: true, pin: savePin_(req.item, req.photos || {}, me) });
        case 'deletePin': gate_(pinDrawing_(req.id), me, req); return out_({ ok: true, pin: deletePin_(req.id, me) });
        default: return out_({ ok: false, error: '알 수 없는 요청' });
      }
    } finally { lock.releaseLock(); }
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message || err) });
  }
}

const READ_ONLY = { ping: 1, drawings: 1, settings: 1, users: 1, notes: 1, pins: 1, userList: 1, myFeedback: 1, feedbackList: 1, adminAll: 1 };
let READ_MEMO = null;   // 읽기 전용 요청 안에서만: 같은 시트를 여러 번 읽지 않게 기억해 둔다
function readOnly_(req, me) {
  switch (req.action) {
    case 'ping': ss_(); return { ok: true, time: Date.now(), me: me };
    case 'drawings': return { ok: true, drawings: drawings_(me), notes: notes_(me), settings: settings_(), me: me };
    case 'settings': return { ok: true, settings: settings_() };
    case 'users': return { ok: true, users: users_(me) };
    case 'notes': return { ok: true, notes: notes_(me) };
    case 'pins': gate_(req.drawingId, me, req); return { ok: true, pins: pins_(req.drawingId), ver: drawingVer_(req.drawingId), comments: comments_(req.drawingId), time: Date.now() };
    case 'userList': return { ok: true, users: userList_(me) };
    case 'adminAll': return Object.assign({ ok: true, me: me, time: Date.now() }, adminAll_(me));
    case 'myFeedback': return { ok: true, list: feedbacks_(me, false) };
    case 'feedbackList': return { ok: true, list: feedbacks_(me, true) };
  }
}
/* ---------- 시트·폴더 ---------- */
let SS__ = null;   // 4.24 한 번의 요청 안에서는 시트를 한 번만 연다 (요청마다 여러 번 열던 것이 느렸음)
function ss_() {
  if (SS__) return SS__;
  const props = PropertiesService.getScriptProperties();
  let id = props.getProperty('PINS_SS_ID'), ss = null;
  if (id) { try { ss = SpreadsheetApp.openById(id); } catch (e) { ss = null; } }
  if (!ss) {
    ss = SpreadsheetApp.create(SS_NAME);
    const d = ss.getSheets()[0]; d.setName('도면');
    d.getRange(1, 1, 1, D_COLS.length).setValues([D_COLS]); d.setFrozenRows(1);
    const p = ss.insertSheet('핀');
    p.getRange(1, 1, 1, P_COLS.length).setValues([P_COLS]); p.setFrozenRows(1);
    props.setProperty('PINS_SS_ID', ss.getId());
  }
  const cache = CacheService.getScriptCache(), okKey = 'ssok_' + ss.getId() + '_' + D_COLS.length;
  if (cache.get(okKey)) { SS__ = ss; return ss; }   // 4.72 시트 칸·탭 확인은 6시간에 한 번만 (요청마다 하던 것이 느렸음)
  const dh = ss.getSheetByName('도면').getRange(1, 1, 1, D_COLS.length);   // 예전 시트에 새 칸(ver) 머리글 추가
  if (dh.getValues()[0][D_COLS.length - 1] !== D_COLS[D_COLS.length - 1]) dh.setValues([D_COLS]);
  if (!ss.getSheetByName('알림')) {   // 협업 요청·완료 알림
    const n = ss.insertSheet('알림');
    n.getRange(1, 1, 1, N_COLS.length).setValues([N_COLS]); n.setFrozenRows(1);
  }
  if (!ss.getSheetByName('댓글')) {   // 핀 댓글
    const c = ss.insertSheet('댓글');
    c.getRange(1, 1, 1, C_COLS.length).setValues([C_COLS]); c.setFrozenRows(1);
  }
  if (!ss.getSheetByName('문의')) {   // 문의·개선사항
    const f = ss.insertSheet('문의');
    f.getRange(1, 1, 1, F_COLS.length).setValues([F_COLS]); f.setFrozenRows(1);
  }
  if (!ss.getSheetByName('사용자')) {   // 예전 버전에서 만든 시트에는 '사용자' 시트가 없다
    const u = ss.insertSheet('사용자');
    u.getRange(1, 1, 1, U_COLS.length).setValues([U_COLS]); u.setFrozenRows(1);
  }
  try { cache.put(okKey, '1', 21600); } catch (e) {}
  SS__ = ss;
  return ss;
}
function folder_(parts) {
  const props = PropertiesService.getScriptProperties();
  let id = props.getProperty('PINS_ROOT_ID'), f = null;
  if (id) { try { f = DriveApp.getFolderById(id); } catch (e) { f = null; } }
  if (!f) { f = DriveApp.createFolder(ROOT_NAME); props.setProperty('PINS_ROOT_ID', f.getId()); }
  parts.forEach(p => { p = String(p).replace(/[\\/]/g, '_'); const it = f.getFoldersByName(p); f = it.hasNext() ? it.next() : f.createFolder(p); });
  return f;
}
function rows_(name) {   // [{row, obj}]
  if (READ_MEMO) { if (!READ_MEMO[name]) READ_MEMO[name] = rows0_(name); return READ_MEMO[name]; }
  return rows0_(name);
}
function rows0_(name) {
  const sh = ss_().getSheetByName(name), n = sh.getLastRow();
  if (n < 2) return { sh, list: [] };
  const cols = name === '도면' ? D_COLS : name === '사용자' ? U_COLS : name === '알림' ? N_COLS : name === '댓글' ? C_COLS : name === '문의' ? F_COLS : P_COLS;
  const v = sh.getRange(2, 1, n - 1, cols.length).getValues();
  return { sh, list: v.map((r, i) => { const o = {}; cols.forEach((c, j) => o[c] = r[j]); o._row = i + 2; return o; }) };
}
function writeRow_(sh, cols, row, o) {
  const vals = [cols.map(c => o[c] === undefined || o[c] === null ? '' : o[c])];
  if (!row) row = sh.getLastRow() + 1;
  sh.getRange(row, 1, 1, cols.length).setNumberFormat('@').setValues(vals.map(r => r.map(x => typeof x === 'string' ? x : String(x))));
  return row;
}

/* ---------- 사용자 ---------- */
function hash_(salt, pw) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + pw, Utilities.Charset.UTF_8));
}
function userOut_(u) { return { name: u.name, admin: u.admin === 'true' || u.admin === true || String(u.admin).toUpperCase() === 'TRUE' }; }
const TEST_TAG = '(테스트)';
function auth_(req) {
  const name = req.tokName || String(req.user || '').trim(), pw = String(req.pw || '');
  if (!name || (!pw && !req.tokName)) throw new Error('로그인이 필요합니다');
  const u = rows_('사용자').list.find(x => String(x.name).trim() === name);
  if (!u) throw new Error('등록되지 않은 이름입니다');
  if (pw) checkPw_('u:' + name, u.salt, pw, u.hash, '비밀번호가 맞지 않습니다');   // 토큰으로 들어와도 비밀번호를 함께 보내면 확인한다 (비밀번호 바꾸기)
  if (u.state === 'wait') throw new Error(WAIT_MSG);
  if (u.state === 'off') throw new Error(OFF_MSG);
  const me = userOut_(u);
  if (me.admin && pinNow_().length < 6) me.pinWeak = true;   // 관리자에게만: PIN을 바꾸라고 알려 준다
  if (me.admin && req.asUser) { me.admin = false; me.asUser = true; me.realName = me.name; me.name = me.name + TEST_TAG; }   // 관리자가 '일반 사용자 모드'로 시험할 때: 임시 테스트 계정(이름(테스트))으로
  return me;
}
/* ---------- 4.85 보안: PIN, 틀린 횟수 제한, 로그인 토큰, 초대 번호, 가입 승인 ---------- */
const WAIT_MSG = '가입 승인을 기다리고 있어요. 관리자가 승인하면 로그인할 수 있어요';
const OFF_MSG = '로그인이 필요합니다. 이 계정은 사용이 중지되어 있어요. 관리자에게 문의해 주세요';   // 4.88 관리자 페이지에서 사용 중지
const props_ = () => PropertiesService.getScriptProperties();
function propJson_(k) { try { return JSON.parse(props_().getProperty(k) || '{}') || {}; } catch (e) { return {}; } }
/* 앱에서 바꾼 PIN(스크립트 속성)이 있으면 그것을, 없으면 스크립트에 적힌 PIN을 쓴다 */
function pinNow_() { return String(props_().getProperty('PINS_PIN') || PIN || ''); }
function fails_(key) { return +(CacheService.getScriptCache().get('bad_' + hash_('k', key)) || 0); }
function addFail_(key) { CacheService.getScriptCache().put('bad_' + hash_('k', key), String(fails_(key) + 1), 600); }
function pinCheck_(req) {
  if (req.inv && inviteOk_(req.inv)) return '';
  if (fails_('pin') >= 60) return 'PIN을 여러 번 틀려 잠시 막혔습니다. 10분 뒤에 다시 해 주세요';
  const now = pinNow_(), got = String(req.pin || '');
  if (now && got === now) return '';
  if (got && propJson_('PINS_PIN_OLD').h !== hash_('pin', got)) addFail_('pin');   // 예전 PIN을 가진 휴대폰이 계속 물어보는 것은 세지 않는다
  return req.inv && !got ? '자동 연결 링크의 기간이 지났습니다. 새 링크를 받거나 PIN을 넣어 주세요' : 'PIN이 맞지 않습니다';
}
function setPin_(pin, me) {
  if (!me.admin) throw new Error('관리자만 바꿀 수 있습니다');
  pin = String(pin || '').trim();
  if (pin.length < 6) throw new Error('PIN은 6자 이상으로 해 주세요');
  props_().setProperty('PINS_PIN_OLD', JSON.stringify({ h: hash_('pin', pinNow_()) }));
  props_().setProperty('PINS_PIN', pin);
  props_().deleteProperty('PINS_INV');   // 예전에 보낸 자동 연결 링크도 함께 끊는다
}
/* 같은 이름·도면에서 10분 안에 10번 틀리면 10분 동안 막는다 */
function checkPw_(key, salt, pw, hash, msg) {
  if (fails_(key) >= 10) throw new Error('여러 번 틀려 잠시 막혔습니다. 10분 뒤에 다시 해 주세요');
  if (hash_(salt, pw) !== hash) { addFail_(key); throw new Error(msg); }
}
/* 로그인 토큰: 앱은 비밀번호 대신 이것을 저장한다. 시트에는 되돌릴 수 없는 형태로만 적고, 180일이 지나면 다시 로그인한다 */
const T_COLS = ['hash', 'name', 'created'], TOK_MS = 180 * 864e5;
function tokSheet_() {
  const ss = ss_(); let sh = ss.getSheetByName('로그인');
  if (!sh) { sh = ss.insertSheet('로그인'); sh.getRange(1, 1, 1, T_COLS.length).setValues([T_COLS]); sh.setFrozenRows(1); }
  const n = sh.getLastRow(), v = n < 2 ? [] : sh.getRange(2, 1, n - 1, T_COLS.length).getValues();
  return { sh, list: v.map((r, i) => ({ hash: String(r[0]), name: String(r[1]), created: +r[2] || 0, _row: i + 2 })) };
}
const rand_ = () => (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
function tokUser_(tok) {
  const h = hash_('tok', String(tok)), c = CacheService.getScriptCache(), hit = c.get('tk_' + h);
  if (hit) return hit;
  const o = tokSheet_().list.find(x => x.hash === h);
  if (!o || Date.now() - o.created > TOK_MS) return '';
  c.put('tk_' + h, o.name, 3600); return o.name;
}
function newTok_(name) {
  const tok = rand_(), { sh, list } = tokSheet_();
  writeRow_(sh, T_COLS, 0, { hash: hash_('tok', tok), name: name, created: Date.now() });
  const mine = list.filter(x => x.name === name).sort((a, b) => b.created - a.created).slice(19);   // 한 사람이 20대까지
  dropRows_(sh, list.filter(x => Date.now() - x.created > TOK_MS || mine.indexOf(x) >= 0));
  return tok;
}
function dropRows_(sh, rows) {
  const c = CacheService.getScriptCache();
  rows.map(x => x).sort((a, b) => b._row - a._row).forEach(x => { sh.deleteRow(x._row); c.remove('tk_' + x.hash); });
}
/* tok을 주면 그 기기만, 안 주면 그 사람의 모든 기기를 로그아웃한다 */
function dropToks_(name, tok) {
  const { sh, list } = tokSheet_(), h = tok ? hash_('tok', String(tok)) : '';
  const rows = list.filter(x => x.name === name && (!h || x.hash === h)); if (!rows.length) return;
  if (sh.getMaxRows() <= rows.length + 1) sh.insertRowsAfter(sh.getMaxRows(), rows.length);
  dropRows_(sh, rows);
}
/* 자동 연결 링크: PIN 대신 7일 동안만 쓰는 초대 번호를 담는다 */
function mkInvite_() {
  const inv = rand_(), o = propJson_('PINS_INV'), now = Date.now();
  Object.keys(o).forEach(k => { if (o[k] < now) delete o[k]; });
  const ks = Object.keys(o).sort((a, b) => o[a] - o[b]); while (ks.length >= 30) delete o[ks.shift()];
  o[hash_('inv', inv)] = now + 7 * 864e5;
  props_().setProperty('PINS_INV', JSON.stringify(o)); return inv;
}
function inviteOk_(inv) { return propJson_('PINS_INV')[hash_('inv', String(inv))] > Date.now(); }
/* 가입 승인(관리자): ok 가 아니면 가입 신청을 지운다 */
function approveUser_(name, ok, me) {
  if (!me.admin) throw new Error('관리자만 할 수 있습니다');
  name = String(name || '').trim();
  const { sh, list } = rows_('사용자'), u = list.find(x => String(x.name).trim() === name && x.state === 'wait');
  if (!u) throw new Error('가입 신청을 찾을 수 없습니다');
  if (ok) {
    u.state = ''; writeRow_(sh, U_COLS, u._row, u);
    addNote_({ to: name, type: 'welcome', from: '도면 하자 핀', text: name + '님, 환영합니다! 연습 도면으로 따라하기를 해 볼까요?' });
  } else sh.deleteRow(u._row);
  return userList_(me);
}
/* 사진이 어느 도면의 핀에 달렸는지. 핀에 없는 파일은 보내지 않는다 */
function hasPhoto_(o, id) { return String(o['data(JSON)'] || '').indexOf(JSON.stringify(id)) >= 0 && photosOf_(o).some(x => x.id === id); }
function photosOf_(o) { const p = pinOut_(o); return (p.photos || []).concat(p.donePhotos || []); }
function photoDrawing_(id) {
  id = String(id || ''); const c = CacheService.getScriptCache(), hit = id && c.get('ph_' + id); if (hit) return hit;
  const o = id && rows_('핀').list.find(x => x.deleted !== 'true' && hasPhoto_(x, id));
  if (!o) throw new Error('사진을 찾을 수 없습니다');
  c.put('ph_' + id, o.drawingId, 21600); return o.drawingId;
}
/* 앱이 만든 사진 폴더(사진/<도면 이름>/) 안의 파일인지 */
function inPhotoFolder_(file) {
  const root = folder_(['사진']).getId(), a = file.getParents();
  while (a.hasNext()) { const b = a.next().getParents(); while (b.hasNext()) if (b.next().getId() === root) return true; }
  return false;
}
function trashPhoto_(id) {
  try { const f = DriveApp.getFileById(id); if (inPhotoFolder_(f)) f.setTrashed(true); CacheService.getScriptCache().remove('ph_' + id); } catch (e) {}
}
/* 핀에 새로 붙이려는 사진 번호: 방금 이 사람이 올린 것이거나, 사진 폴더에 있으면서 다른 핀에 쓰이지 않은 것만 */
function newPhotoOk_(id, pinId, me) {
  if (CacheService.getScriptCache().get('up_' + id) === (me.realName || me.name)) return true;
  if (rows_('핀').list.some(o => o.id !== pinId && hasPhoto_(o, id))) return false;
  try { return inPhotoFolder_(DriveApp.getFileById(id)); } catch (e) { return false; }
}
/* 비밀번호 바꾸기: 지금 비밀번호(req.pw)는 auth_ 에서 이미 확인했다 */
/* ---------- 공용 설정 (관리자가 정함): 현장 이름, 현장 업체 목록 ---------- */
const DEF_SETTINGS = { site: '온천제2공영아파트일원 가로주택정비사업',
  vendors: [['세모건설', '토목'], ['동우건설', '골조'], ['수우전기', '전기'], ['정진설비', '설비'], ['HK안전시스템', '안전시설물'], ['청오건설', '방수']] };
function settings_() {
  let o = null; try { o = JSON.parse(PropertiesService.getScriptProperties().getProperty('PINS_SETTINGS') || 'null'); } catch (e) {}
  o = Object.assign({}, DEF_SETTINGS, o || {});
  o.pushReady = !!(o.push && o.push.vapid && PropertiesService.getScriptProperties().getProperty('PINS_PUSH_SA'));   // 비밀 키는 내보내지 않고 준비 여부만
  return o;
}
function saveSettings_(n, me) {
  if (!me.admin) throw new Error('관리자만 바꿀 수 있습니다');
  const o = settings_();
  if (n.site !== undefined) o.site = String(n.site || '').trim().slice(0, 80);
  if (Array.isArray(n.vendors)) o.vendors = cleanVendors_(n.vendors).slice(0, 150);
  // 4.84 현장 목록 관리: 팀 [키, 이름, 색, 핀 글자, 숨김], 공종 목록, 품질팀 종류
  if (Array.isArray(n.teams)) o.teams = n.teams.map(t => [String(t[0] || '').trim().slice(0, 10), String(t[1] || '').trim().slice(0, 20), /^#[0-9A-Fa-f]{6}$/.test(t[2]) ? t[2] : '#6B7280', String(t[3] || '').trim().slice(0, 2), !!t[4]]).filter(t => t[0] && t[1]).slice(0, 20);
  if (Array.isArray(n.works)) o.works = strList_(n.works, 150);
  if (Array.isArray(n.qkinds)) o.qkinds = strList_(n.qkinds, 30);
  if (Array.isArray(n.renames) && n.renames.length) renamePins_(n.renames);
  if (n.clearDrawingVendors) clearDrawingVendors_();
  if (n.push !== undefined) {   // 휴대폰 알림: 웹 앱 설정(공개값)과 VAPID 공개 키
    const q = n.push || {}, cfg = q.cfg || {};
    o.push = q.vapid ? { vapid: String(q.vapid).trim(), cfg: { apiKey: String(cfg.apiKey || ''), projectId: String(cfg.projectId || ''), messagingSenderId: String(cfg.messagingSenderId || ''), appId: String(cfg.appId || '') } } : null;
  }
  if (n.pushKey !== undefined) {   // 서비스 계정 키(JSON): 서버에만 저장, 앱에는 다시 보내지 않는다
    const k = String(n.pushKey || '').trim();
    if (!k) PropertiesService.getScriptProperties().deleteProperty('PINS_PUSH_SA');
    else { const j = JSON.parse(k); if (!j.private_key || !j.client_email || !j.project_id) throw new Error('서비스 계정 키(JSON)가 아닙니다');
      PropertiesService.getScriptProperties().setProperty('PINS_PUSH_SA', JSON.stringify({ project_id: j.project_id, client_email: j.client_email, private_key: j.private_key }));
      CacheService.getScriptCache().remove('PUSH_AT'); }
  }
  delete o.pushReady;
  PropertiesService.getScriptProperties().setProperty('PINS_SETTINGS', JSON.stringify(o));
  return settings_();
}
/* ---------- 사용자 관리 (관리자) ---------- */
function userList_(me) {
  if (!me.admin) throw new Error('관리자만 볼 수 있습니다');
  return rows_('사용자').list.filter(u => String(u.name).trim()).map(u => ({ name: String(u.name).trim(), admin: userOut_(u).admin, created: +u.created || 0, lastLogin: +u.lastLogin || 0, wait: u.state === 'wait', off: u.state === 'off' }));
}
function setAdmin_(name, admin, me) {
  if (!me.admin) throw new Error('관리자만 바꿀 수 있습니다');
  const { sh, list } = rows_('사용자');
  const u = list.find(x => String(x.name).trim() === String(name || '').trim()); if (!u) throw new Error('없는 사용자입니다');
  if (admin && (u.state === 'wait' || u.state === 'off')) throw new Error('지금 쓸 수 있는 계정만 관리자로 지정할 수 있습니다');
  if (!admin && list.filter(x => userOut_(x).admin).length <= 1 && userOut_(u).admin) throw new Error('관리자가 한 명은 있어야 합니다');
  u.admin = admin ? 'true' : 'false'; writeRow_(sh, U_COLS, u._row, u);
  return userList_(me);
}
/* 4.88 사용 중지(그만둔 사람 등): 로그인을 막고 모든 기기에서 로그아웃한다. 그 사람이 남긴 핀·사진·댓글은 그대로 둔다 */
function stopUser_(name, stop, me) {
  if (!me.admin) throw new Error('관리자만 할 수 있습니다');
  name = String(name || '').trim();
  if (name === (me.realName || me.name)) throw new Error('내 계정은 사용 중지할 수 없습니다');
  const { sh, list } = rows_('사용자'), u = list.find(x => String(x.name).trim() === name); if (!u) throw new Error('없는 사용자입니다');
  if (u.state === 'wait') throw new Error('아직 승인하지 않은 가입 신청입니다');
  u.state = stop ? 'off' : ''; if (stop) u.admin = 'false';
  writeRow_(sh, U_COLS, u._row, u);
  if (stop) dropToks_(name);
  return userList_(me);
}
/* ---------- 4.88 관리자 페이지 (데스크톱, pintalk/admin/) ----------
   협업 도면의 핀·댓글과 사용자·문의·설정을 한 번에 보낸다. 개인 도면은 개수만 보내고 이름·내용은 보내지 않는다 */
function adminAll_(me) {
  if (!me.admin) throw new Error('관리자만 볼 수 있습니다');
  const D = rows_('도면').list, shared = D.filter(o => !o.owner), ids = {}, sz = sizes_();
  shared.forEach(o => { ids[o.id] = 1; });
  return {
    drawings: shared.map(o => Object.assign(drawingOut_(o), { size: +sz[o.id] || 0 })),
    privateCount: D.filter(o => o.owner && o.deleted !== 'true').length,
    pins: rows_('핀').list.filter(o => ids[o.drawingId] && o.deleted !== 'true').map(pinOut_),
    comments: rows_('댓글').list.filter(c => ids[c.drawingId] && c.deleted !== 'true').map(commentOut_),
    invites: rows_('알림').list.filter(n => n.type === 'invite' && n.state === 'pending' && ids[n.drawingId]).map(n => ({ to: n.to, drawingId: n.drawingId, created: +n.created || 0 })),
    users: userList_(me), feedback: feedbacks_(me, true), settings: settings_()
  };
}
/* 협업에서 빼기: 올린 사람과 관리자. 그 도면에 핀을 찍은 사람은 KEEP_PARTS 때문에 계속 볼 수 있다 */
function removeMember_(id, name, me) {
  const { sh, list } = rows_('도면'), o = list.find(x => x.id === id); if (!o || o.owner) throw new Error('도면이 없습니다');
  if (!me.admin && !(o.by && o.by === me.name)) throw new Error('도면을 올린 사람과 관리자만 할 수 있습니다');
  o.members = JSON.stringify(names_(o.members).filter(x => x !== String(name || '').trim())); o.updated = Date.now();
  writeRow_(sh, D_COLS, o._row, o);
  return drawingOut_(o);
}
/* 삭제한 협업 도면 되살리기 (삭제는 표시만 하므로 핀과 파일이 남아 있다) */
function restoreDrawing_(id, me) {
  if (!me.admin) throw new Error('관리자만 할 수 있습니다');
  const { sh, list } = rows_('도면'), o = list.find(x => x.id === id); if (!o || o.owner) throw new Error('도면이 없습니다');
  o.deleted = 'false'; o.updated = Date.now(); writeRow_(sh, D_COLS, o._row, o);
  return drawingOut_(o);
}
function resetPw_(name, me) {
  if (!me.admin) throw new Error('관리자만 초기화할 수 있습니다');
  const { sh, list } = rows_('사용자');
  const u = list.find(x => String(x.name).trim() === String(name || '').trim()); if (!u) throw new Error('없는 사용자입니다');
  const temp = String(parseInt(rand_().slice(0, 12), 16)).slice(-8).padStart(8, '0');   // 8자리 임시 비밀번호
  u.salt = Utilities.getUuid(); u.hash = hash_(u.salt, temp); writeRow_(sh, U_COLS, u._row, u);
  dropToks_(String(u.name).trim());   // 로그인되어 있던 기기도 모두 로그아웃
  return temp;
}
function changePw_(me, pw) {
  if (me.asUser) throw new Error('테스트 계정에서는 비밀번호를 바꿀 수 없습니다. 관리자로 돌아가서 바꿔 주세요');
  pw = String(pw || '');
  if (pw.length < 8) throw new Error('새 비밀번호는 8자 이상으로 해 주세요');
  const { sh, list } = rows_('사용자');
  const u = list.find(x => String(x.name).trim() === me.name); if (!u) throw new Error('등록되지 않은 이름입니다');
  u.salt = Utilities.getUuid(); u.hash = hash_(u.salt, pw);
  writeRow_(sh, U_COLS, u._row, u);
  dropToks_(me.name);   // 다른 기기는 새 비밀번호로 다시 로그인
}
function login_(req) {
  const name = String(req.user || '').trim(), pw = String(req.pw || '');
  if (!name) throw new Error('이름을 넣어 주세요');
  if (pw.length < 4) throw new Error('비밀번호는 4자 이상으로 해 주세요');
  const { sh, list } = rows_('사용자');
  const u = list.find(x => String(x.name).trim() === name);
  if (u) {
    checkPw_('u:' + name, u.salt, pw, u.hash, '비밀번호가 맞지 않습니다');
    if (u.state === 'wait') throw new Error(WAIT_MSG);
    if (u.state === 'off') throw new Error(OFF_MSG);
    u.lastLogin = Date.now(); writeRow_(sh, U_COLS, u._row, u);
    return { me: userOut_(u), time: Date.now(), tok: req.wantTok ? newTok_(name) : undefined };
  }
  if (!req.register) return { newUser: true };   // 처음 보는 이름: 앱에서 한 번 더 확인받고 등록
  if (pw.length < 8) throw new Error('비밀번호는 8자 이상으로 해 주세요');
  if (name.length > 30 || name.indexOf(TEST_TAG) >= 0) throw new Error('쓸 수 없는 이름입니다');
  if (list.filter(x => x.state === 'wait').length >= 30) throw new Error('가입 신청이 너무 많습니다. 관리자에게 알려 주세요');
  const salt = Utilities.getUuid(), now = Date.now();
  const o = { name: name, salt: salt, hash: hash_(salt, pw), admin: list.length ? 'false' : 'true', created: now, lastLogin: now, state: list.length ? 'wait' : '' };   // 첫 사용자 = 관리자, 그다음부터는 관리자 승인이 필요
  writeRow_(sh, U_COLS, 0, o);
  if (o.state === 'wait') {
    list.filter(u => userOut_(u).admin).forEach(u => addNote_({ to: String(u.name).trim(), type: 'join', from: name, text: name }));
    throw new Error('가입 신청을 보냈어요. 관리자가 승인하면 로그인할 수 있어요');
  }
  addNote_({ to: name, type: 'welcome', from: '도면 하자 핀', text: name + '님, 환영합니다! 연습 도면으로 따라하기를 해 볼까요?' });   // 첫 사용자 환영 알림
  return { me: userOut_(o), created: true, time: now, tok: req.wantTok ? newTok_(name) : undefined };
}

/* ---------- 도면 ---------- */
function drawingOut_(o) {
  return { id: o.id, name: o.name, pages: +o.pages || 1, created: +o.created || 0, updated: +o.updated || 0, deleted: o.deleted === 'true' || o.deleted === true, by: o.by || '', ver: o.ver || '', pageNames: names_(o.pageNames), kind: o.kind || '', locked: !!o.lockHash,
    members: names_(o.members), vendors: vendorsOf_(o.vendors), private: !!o.owner };   // 비밀번호 자체는 내보내지 않는다
}
/* 협업 요청을 수락한 사람(members): 잠긴 도면도 비밀번호 없이 연다 */
function isMember_(o, me) { return names_(o.members).indexOf(me.name) >= 0; }
/* 핀톡 4.68: 협업 도면은 초대받은 사람만 보고 받는다.
   볼 수 있는 사람 = 관리자 · 올린 사람 · 협업 요청을 수락한 사람(members)
   KEEP_PARTS 가 true 이면, 초대 기능 전에 이미 그 도면에 핀을 올렸거나 조치완료한 사람(참가자)도 계속 본다 */
const KEEP_PARTS = true;
function canSee_(o, me, pins) {
  if (!o) return false;
  if (o.owner) return o.owner === me.name;   // 개인 도면은 올린 사람만 (관리자도 못 봄)
  if (me.admin || (o.by && o.by === me.name) || isMember_(o, me)) return true;
  if (!KEEP_PARTS) return false;
  const mine = (pins || rows_('핀').list).filter(p => p.drawingId === o.id && p.deleted !== 'true');
  return parts_(mine).indexOf(me.name) >= 0;
}
/* 도면 비밀번호: 잠긴 도면은 올린 사람·관리자가 아니면 req.lockPw 가 맞아야 통과 */
/* 협업 도면의 이름·쪽 편집·파일 교체·삭제는 올린 사람과 관리자만 */
function owner_(id, me) {
  const o = rows_('도면').list.find(x => x.id === id);
  if (!o || me.admin || !o.by || o.by === me.name) return;
  throw new Error('도면을 올린 사람과 관리자만 바꿀 수 있어요');
}
function gate_(id, me, req) {
  if (!id) return;
  const o = rows_('도면').list.find(x => x.id === id);
  if (!o) return;
  if (!canSee_(o, me)) throw new Error('도면이 없습니다');   // 개인 도면은 올린 사람만, 협업 도면은 초대받은 사람만 (4.68)
  if (!o.lockHash || me.admin || (o.by && o.by === me.name) || isMember_(o, me)) return;   // 협업 요청을 수락한 사람은 비밀번호 없이
  if (!req.lockPw) throw new Error('LOCKED: 도면 비밀번호를 넣어야 열립니다');
  checkPw_('d:' + id + ':' + me.name, o.lockSalt, String(req.lockPw), o.lockHash, 'LOCKED: 도면 비밀번호가 틀렸습니다');
}
function setLock_(id, pw, me) {
  const { sh, list } = rows_('도면');
  const o = list.find(x => x.id === id); if (!o || (o.owner && o.owner !== me.name)) throw new Error('도면이 없습니다');
  if (!me.admin && !(o.by && o.by === me.name)) throw new Error('도면을 올린 사람과 관리자만 도면 비밀번호를 바꿀 수 있습니다');
  pw = String(pw || '');
  if (pw && pw.length < 4) throw new Error('도면 비밀번호는 4자 이상으로 해 주세요');
  if (pw) { o.lockSalt = Utilities.getUuid(); o.lockHash = hash_(o.lockSalt, pw); } else { o.lockSalt = ''; o.lockHash = ''; }
  o.updated = Date.now();
  writeRow_(sh, D_COLS, o._row, o);
  return drawingOut_(o);
}
function vendorsOf_(t) { if (!t) return null; try { const a = JSON.parse(t); return Array.isArray(a) ? a : null; } catch (e) { return null; } }
function cleanVendors_(list) { return (Array.isArray(list) ? list : []).map(v => { const r = [String(v[0] || '').trim().slice(0, 40), String(v[1] || '').trim().slice(0, 40), Array.isArray(v[2]) ? v[2].map(String).slice(0, 20) : []];
  if (v[3] && typeof v[3] === 'object') { const x = v[3]; r.push({ works: strList_(x.works || [], 20), contact: String(x.contact || '').trim().slice(0, 80), off: !!x.off }); }   // 4.84 공종 여러 개·연락처·사용 안 함
  return r; }).filter(v => v[0]).slice(0, 150); }
function strList_(a, max) { const out = []; (a || []).forEach(x => { const t = String(x || '').trim().slice(0, 40); if (t && out.indexOf(t) < 0) out.push(t); }); return out.slice(0, max); }
/* 4.84 현장 목록에서 업체·공종 이름을 바꾸면 그 이름이 적힌 핀도 함께 바꾼다. r = [{k:'v'|'w', from, to}] */
function renamePins_(rs) {
  rs = rs.filter(r => r && (r.k === 'v' || r.k === 'w') && String(r.from || '').trim() && String(r.to || '').trim() && r.from !== r.to).slice(0, 50);
  if (!rs.length) return 0;
  const { sh, list } = rows_('핀'), now = Date.now(); let n = 0;
  list.forEach(o => {
    let x = {}; try { x = JSON.parse(o['data(JSON)'] || '{}'); } catch (e) { return; }
    let ch = false;
    rs.forEach(r => { const key = r.k === 'v' ? 'vendor' : 'work'; if (String(x[key] || '').trim() === String(r.from).trim()) { x[key] = String(r.to).trim(); ch = true; } });
    if (!ch) return;
    const q = pinOut_(o); q.vendor = x.vendor || ''; q.work = x.work || ''; q.trade = [q.vendor, q.work].filter(String).join(' '); q.updated = now;
    writeRow_(sh, P_COLS, o._row, pinRow_(q)); n++;
  });
  return n;
}
/* 4.84 모든 도면이 현장 목록 하나를 쓰도록 도면마다 따로 둔 업체 목록을 비운다 */
function clearDrawingVendors_() {
  const { sh, list } = rows_('도면');
  list.forEach(o => { if (o.vendors) { o.vendors = ''; writeRow_(sh, D_COLS, o._row, o); } });
}
function setVendors_(id, list) {   // 4.22 도면별 업체 목록
  const { sh, list: rows } = rows_('도면');
  const o = rows.find(x => x.id === id); if (!o) throw new Error('도면이 없습니다');
  o.vendors = JSON.stringify(cleanVendors_(list)); o.updated = Date.now();
  writeRow_(sh, D_COLS, o._row, o);
  return drawingOut_(o);
}
/* 개인 도면 ↔ 협업 도면 (4.41). 올린 사람만 바꿀 수 있다 */
function setPrivate_(id, priv, me) {
  const { sh, list } = rows_('도면');
  const o = list.find(x => x.id === id); if (!o) throw new Error('도면이 없습니다');
  if (o.owner ? o.owner !== me.name : (o.by && o.by !== me.name)) throw new Error('도면을 올린 사람만 바꿀 수 있어요');
  o.owner = priv ? me.name : ''; o.updated = Date.now();
  writeRow_(sh, D_COLS, o._row, o);
  return drawingOut_(o);
}
function setKind_(id, kind, me) {   // 원래 파일 종류(PDF·DWG) 고치기
  const { sh, list } = rows_('도면');
  const o = list.find(x => x.id === id); if (!o) throw new Error('도면이 없습니다');
  if (!me.admin && !(o.by && o.by === me.name)) throw new Error('도면을 올린 사람과 관리자만 파일 종류를 바꿀 수 있습니다');
  o.kind = kind === 'dwg' ? 'dwg' : 'pdf';
  writeRow_(sh, D_COLS, o._row, o);
  return drawingOut_(o);
}
function pinDrawing_(pinId) { const o = rows_('핀').list.find(x => x.id === pinId); return o ? o.drawingId : ''; }
/* 참가자: 핀을 올렸거나 핀을 조치완료로 바꾼 사람 */
function parts_(pins) {
  const s = [];
  pins.forEach(p => {
    const add = n => { n = String(n || '').trim(); if (n && s.indexOf(n) < 0) s.push(n); };
    add(p.by);
    if (p.status === 'done') { let x = {}; try { x = JSON.parse(p['data(JSON)'] || '{}'); } catch (e) {} add(x.doneBy); }
  });
  return s;
}
function drawings_(me) {
  const pins = rows_('핀').list.filter(p => p.deleted !== 'true');
  const sz = sizes_();
  return rows_('도면').list.filter(o => canSee_(o, me, pins)).map(o => {
    const d = drawingOut_(o), mine = pins.filter(p => p.drawingId === o.id);
    d.size = +sz[o.id] || 0;
    d.open = mine.filter(p => p.status !== 'done').length; d.done = mine.length - d.open;
    d.parts = parts_(mine);
    return d;
  });
}
function uploadDrawing_(d, data, by) {
  const { sh, list } = rows_('도면');
  const ex = list.find(o => o.id === d.id);
  if (ex) return drawingOut_(ex);   // 이미 올라간 도면
  const blob = Utilities.newBlob(Utilities.base64Decode(data), 'application/pdf', String(d.name).replace(/[\\/]/g, '_') + '.pdf');
  const file = folder_(['도면']).createFile(blob); setSize_(d.id, blob.getBytes().length);
  const now = Date.now();
  const o = { id: d.id, name: d.name, pages: d.pages || 1, fileId: file.getId(), created: d.created || now, updated: now, deleted: 'false', by: by || '', kind: d.kind === 'dwg' ? 'dwg' : (d.kind === 'pdf' ? 'pdf' : ''), members: '[]', owner: d.private ? (by || '') : '' };
  writeRow_(sh, D_COLS, 0, o);
  return drawingOut_(o);
}
function patchDrawing_(id, patch) {
  const { sh, list } = rows_('도면');
  const o = list.find(x => x.id === id); if (!o) throw new Error('도면이 없습니다');
  if (patch.name) o.name = patch.name;
  if (patch.deleted) o.deleted = 'true';   // 시트 기록과 드라이브 파일은 지우지 않고 '삭제' 표시만 한다
  o.updated = Date.now();
  writeRow_(sh, D_COLS, o._row, o);
  return drawingOut_(o);
}
function names_(v) { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a.map(x => String(x || '')) : []; } catch (e) { return []; } }
function setPageNames_(id, names) {
  const { sh, list } = rows_('도면');
  const o = list.find(x => x.id === id); if (!o) throw new Error('도면이 없습니다');
  o.pageNames = JSON.stringify((names || []).map(x => String(x || '').slice(0, 40))); o.updated = Date.now();
  writeRow_(sh, D_COLS, o._row, o);
  return drawingOut_(o);
}
function drawingVer_(id) { const o = rows_('도면').list.find(x => x.id === id); return o ? (o.ver || '') : ''; }
/* 쪽 더하기·빼기·순서 바꾸기: 새 PDF로 바꾸고, 핀의 쪽 번호를 map(예전 쪽 → 새 쪽)대로 옮긴다.
   예전 PDF 파일은 드라이브에 그대로 남겨 둔다. */
function replaceDrawingFile_(id, data, pages, map, me, names) {
  const { sh, list } = rows_('도면');
  const o = list.find(x => x.id === id); if (!o) throw new Error('도면이 없습니다');
  const P = rows_('핀'), mine = P.list.filter(x => x.drawingId === id && x.deleted !== 'true');
  const lost = mine.filter(x => !map[+x.page]);
  if (lost.length) throw new Error('빼려는 쪽에 핀이 있습니다 (' + lost.map(x => x.no + '번').join(', ') + '). 새로 고친 뒤 다시 해 주세요');
  const now = Date.now(), stamp = Utilities.formatDate(new Date(now), 'Asia/Seoul', 'yyMMdd HHmm');
  const blob = Utilities.newBlob(Utilities.base64Decode(data), 'application/pdf', String(o.name).replace(/[\\/]/g, '_') + ' (' + stamp + ').pdf');
  o.fileId = folder_(['도면']).createFile(blob).getId(); setSize_(id, blob.getBytes().length);
  o.pages = +pages || 1; o.updated = now; o.ver = String(now); o.by = o.by || me.name;
  if (names) o.pageNames = JSON.stringify(names.map(x => String(x || '').slice(0, 40)));
  writeRow_(sh, D_COLS, o._row, o);
  mine.forEach(x => {
    const np = +map[+x.page];
    if (np !== +x.page) { const q = pinOut_(x); q.page = np; q.updated = now; writeRow_(P.sh, P_COLS, x._row, pinRow_(q)); }
  });
  return drawingOut_(o);
}
function drawingFile_(id) {
  const o = rows_('도면').list.find(x => x.id === id); if (!o) throw new Error('도면이 없습니다');
  const bytes = DriveApp.getFileById(o.fileId).getBlob().getBytes();
  setSize_(id, bytes.length);
  return Utilities.base64Encode(bytes);
}
/* 도면 파일 크기(바이트): 받을 때 몇 % 받았는지 보여 주려고 목록에 함께 보낸다. 시트 칸을 늘리지 않고 스크립트 속성에 둔다 */
function sizes_() { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('PINS_SIZES') || '{}') || {}; } catch (e) { return {}; } }
function setSize_(id, n) {
  try { const o = sizes_(); if (o[id] !== n) { o[id] = n; PropertiesService.getScriptProperties().setProperty('PINS_SIZES', JSON.stringify(o)); } } catch (e) {}
}

/* ---------- 핀 ---------- */
function pinOut_(o) {
  let extra = {}; try { extra = JSON.parse(o['data(JSON)'] || '{}'); } catch (e) {}
  return Object.assign(extra, {
    id: o.id, drawingId: o.drawingId, no: +o.no, page: +o.page, status: o.status || 'open', trade: o.trade || '', text: o.text || '',
    by: o.by || '', editor: o.editor || '', created: +o.created || 0, updated: +o.updated || 0, doneAt: +o.doneAt || null,
    deleted: o.deleted === 'true'
  });
}
function pins_(drawingId) { return rows_('핀').list.filter(o => o.drawingId === drawingId).map(pinOut_); }
function pinRow_(p) {
  const ph = x => { const o = { k: x.k, id: x.id, w: x.w, h: x.h }; if (x.rep) o.rep = true; if (x.at) o.at = x.at; if (x.lines) o.lines = x.lines; return o; };   // at: 사진 날짜, lines: 사진 위 균열선
  const extra = { nx: p.nx, ny: p.ny, px: p.px, py: p.py, shape: p.shape || null, doneBy: p.doneBy || '', team: p.team || '', vendor: p.vendor || '', work: p.work || '', crack: p.crack || null, rec: p.rec || '', doneText: p.doneText || '',
    photos: (p.photos || []).map(ph), donePhotos: (p.donePhotos || []).map(ph) };
  return Object.assign({}, p, { deleted: p.deleted ? 'true' : 'false', doneAt: p.doneAt || '', 'data(JSON)': JSON.stringify(extra) });
}
// 사진 묶음(list) 정리: 새로 온 사진은 드라이브에 저장, 앱에서 지운 사진은 휴지통으로
function syncPhotos_(list, before, photos, folderParts, prefix, pinId, me) {
  const had = (before || []).map(x => x.id);
  list = (list || []).map(x => x.id && had.indexOf(x.id) < 0 && !newPhotoOk_(x.id, pinId, me) ? Object.assign({}, x, { id: null }) : x);   // 다른 핀의 사진이나 앱 밖의 파일은 붙일 수 없다
  const out = (list || []).map((x, i) => {
    if (!x.id && photos[x.k]) {
      const blob = Utilities.newBlob(Utilities.base64Decode(photos[x.k]), 'image/jpeg', prefix + ' ' + (i + 1) + '.jpg');
      x.id = folder_(folderParts).createFile(blob).getId();
    }
    const o = { k: x.k, id: x.id, w: x.w, h: x.h }; if (x.rep) o.rep = true; if (x.at) o.at = x.at; if (x.lines) o.lines = x.lines;
    return o;
  }).filter(x => x.id);
  const keep = out.map(x => x.id);
  (before || []).forEach(x => { if (x.id && keep.indexOf(x.id) < 0) trashPhoto_(x.id); });
  return out;
}
function savePin_(p, photos, me) {
  const { sh, list } = rows_('핀');
  const ex = list.find(o => o.id === p.id);
  if (ex && ex.deleted === 'true') return pinOut_(ex);   // 다른 사람이 지운 핀은 되살리지 않는다
  if (ex && ex.drawingId !== p.drawingId) throw new Error('이 도면의 핀이 아닙니다');
  const now = Date.now(), old = ex ? pinOut_(ex) : null;
  // 상태: 조치완료로 바뀌면 누른 사람과 시각을 서버에서 적는다
  let becameDone = false;
  const tellOwner = q => {
    if (!old || !old.by || old.by === me.name) return;
    if (becameDone) { addNote_({ to: old.by, type: 'done', from: me.name, drawingId: q.drawingId, pinId: q.id, text: label_(q, list) }); return; }
    // 4.74 조치완료로 바꾸지 않아도, 다른 사람이 내 핀에 조치 후 사진을 더하거나 조치 후 코멘트를 남기면 알림 (type doneinfo)
    const had = {}; (old.donePhotos || []).forEach(x => { if (x && x.id) had[x.id] = 1; });
    const nPh = (q.donePhotos || []).filter(x => x && x.id && !had[x.id]).length;
    const dt = String(q.doneText || ''), dtNew = dt.trim() && dt !== String(old.doneText || '');
    if (!nPh && !dtNew) return;
    const N = rows_('알림').list, ago = Date.now() - 10 * 60e3;   // 10분 안에 같은 사람이 같은 핀에 보낸 안 읽은 알림이 있으면 한 번만
    if (N.some(n => n.type === 'doneinfo' && n.to === old.by && n.from === me.name && n.pinId === q.id && n.read !== 'true' && +n.created > ago)) return;
    const what = [nPh ? String(nPh) : '', dtNew ? (dt.length > 60 ? dt.slice(0, 60) + '…' : dt) : ''];
    addNote_({ to: old.by, type: 'doneinfo', from: me.name, drawingId: q.drawingId, pinId: q.id, text: label_(q, list) + '\n' + what[0] + '\n' + what[1] });
  };
  const setDone = (q, status) => {
    const was = old ? old.status : 'open';
    q.status = status === 'done' ? 'done' : 'open';
    if (q.status === 'done' && was !== 'done') { q.doneAt = now; q.doneBy = me.name; becameDone = true; }
    else if (q.status === 'done') { q.doneAt = old.doneAt; q.doneBy = old.doneBy || ''; }
    else { q.doneAt = ''; q.doneBy = ''; }
  };
  const dname = (rows_('도면').list.find(o => o.id === p.drawingId) || {}).name || p.drawingId;
  // 다른 사람의 핀: 관리자가 아니면 상태(조치완료)와 조치완료 사진만 바꾼다
  if (old && old.by && old.by !== me.name && !me.admin) {
    const q = Object.assign({}, old);
    setDone(q, p.status);
    const dp = syncPhotos_(p.donePhotos, old.donePhotos, photos, ['사진', dname], label_(old) + ' 핀 조치완료', p.id, me);
    const dpChanged = JSON.stringify(dp.map(x => [x.id, !!x.rep])) !== JSON.stringify((old.donePhotos || []).map(x => [x.id, !!x.rep]));
    q.donePhotos = dp;
    const dtChanged = typeof p.doneText === 'string' && p.doneText !== (old.doneText || '');   // 조치 후 코멘트는 누구나 (조치완료처럼)
    if (dtChanged) q.doneText = p.doneText;
    if (q.status !== old.status || dpChanged || dtChanged) { q.editor = me.name; q.updated = now; }
    writeRow_(sh, P_COLS, ex._row, pinRow_(q));
    tellOwner(q);
    return pinOut_(pinRow_(q));
  }
  p.by = old ? (old.by || me.name) : me.name;   // 만든 사람은 바뀌지 않는다
  p.editor = me.name;
  setDone(p, p.status);
  // 번호: 팀마다 따로, 찍은 날짜(created) 순서로 매긴다 (공1, 안1 …, 핀톡 3.76~). 앱도 같은 규칙으로 번호를 보여 준다
  if (!(+p.created > 0)) p.created = old && old.created ? old.created : now;
  p.no = rankNo_(p, list);
  // 사진(조치 전)과 조치완료 사진
  p.photos = syncPhotos_(p.photos, old ? old.photos : [], photos, ['사진', dname], label_(p) + ' 핀', p.id, me);
  p.donePhotos = syncPhotos_(p.donePhotos, old ? old.donePhotos : [], photos, ['사진', dname], label_(p) + ' 핀 조치완료', p.id, me);
  p.updated = now;
  writeRow_(sh, P_COLS, ex ? ex._row : 0, pinRow_(p));
  tellOwner(p);
  return pinOut_(pinRow_(p));
}
function label_(p, list) { return String(p.team || '').charAt(0) + (list ? rankNo_(p, list) : p.no); }
// 같은 도면·같은 팀에서 찍은 날짜 순서 (같으면 id 순), 지운 핀은 빼고 센다
function rankNo_(p, list) {
  const team = String(p.team || ''), t = +p.created || 0, memo = p.rec === 'memo';   // 조치 전·후 핀과 기록 핀은 번호를 따로 (핀톡 4.21)
  return 1 + list.filter(o => o.drawingId === p.drawingId && o.id !== p.id && String(o.deleted) !== 'true').map(pinOut_)
    .filter(o => String(o.team || '') === team && (o.rec === 'memo') === memo && ((+o.created || 0) < t || ((+o.created || 0) === t && String(o.id) < String(p.id)))).length;
}   // 핀 이름: 팀 글자 + 번호 (공1)
function deletePin_(id, me) {
  const { sh, list } = rows_('핀');
  const o = list.find(x => x.id === id); if (!o) return null;
  const p = pinOut_(o);
  if (p.by && p.by !== me.name && !me.admin) return p;   // 다른 사람의 핀은 지우지 않는다(앱은 다음 동기화 때 다시 받는다)
  (p.photos || []).concat(p.donePhotos || []).forEach(x => { if (x.id) trashPhoto_(x.id); });
  p.deleted = true; p.editor = me.name; p.updated = Date.now(); p.photos = []; p.donePhotos = [];
  writeRow_(sh, P_COLS, o._row, pinRow_(p));
  return p;
}
/* ---------- 협업 요청·알림 ---------- */
function addNote_(n) {
  const { sh } = rows_('알림');
  writeRow_(sh, N_COLS, 0, Object.assign({ id: Utilities.getUuid(), created: Date.now(), read: 'false', state: n.type === 'invite' ? 'pending' : '' }, n));
  if (n.type !== 'welcome') { try { pushTo_(n.to, n); } catch (e) { console.log('push 실패: ' + e); } }   // 휴대폰 알림 (설정이 없으면 아무것도 안 함)
}
function users_(me) {
  const U = rows_('사용자').list.filter(u => u.state !== 'wait' && u.state !== 'off'), l = U.map(u => String(u.name).trim()).filter(Boolean);
  if (me.admin || me.asUser) U.filter(u => userOut_(u).admin).forEach(u => l.push(String(u.name).trim() + TEST_TAG));   // 관리자는 자기 테스트 계정에도 보낼 수 있게
  return l;
}
function invite_(id, to, me) {
  const o = rows_('도면').list.find(x => x.id === id); if (!o || o.deleted === 'true') throw new Error('도면이 없습니다');
  if (o.owner) throw new Error('개인 도면은 협업 요청을 보낼 수 없어요. 먼저 협업 도면으로 바꿔 주세요');
  if (!me.admin && !(o.by && o.by === me.name)) throw new Error('도면을 올린 사람과 관리자만 협업 요청을 보낼 수 있습니다');
  const users = users_({ admin: true }), N = rows_('알림').list;
  let sent = 0;
  (to || []).map(x => String(x || '').trim()).forEach(name => {
    if (!name || users.indexOf(name) < 0 || name === o.by || isMember_(o, { name: name })) return;
    if (N.some(n => n.type === 'invite' && n.to === name && n.drawingId === id && n.state === 'pending')) return;   // 이미 보낸 요청
    addNote_({ to: name, type: 'invite', from: me.name, drawingId: id, text: o.name }); sent++;
  });
  return sent;
}
function notes_(me) {
  const D = rows_('도면').list;
  return rows_('알림').list.filter(n => n.to === me.name).sort((a, b) => +b.created - +a.created).slice(0, 60).map(n => {
    const d = D.find(x => x.id === n.drawingId) || {};
    return { id: n.id, type: n.type, from: n.from, drawingId: n.drawingId, pinId: n.pinId || '', text: n.text || '', drawingName: d.name || n.text || '',
      created: +n.created || 0, read: n.read === 'true', state: n.state || '', gone: !d.id || d.deleted === 'true' };
  });
}
function readNotes_(me) {
  const { sh, list } = rows_('알림');
  list.filter(n => n.to === me.name && n.read !== 'true').forEach(n => { n.read = 'true'; writeRow_(sh, N_COLS, n._row, n); });
}
/* ---------- 핀 댓글 ---------- */
function commentOut_(c) { return { id: c.id, pinId: c.pinId, by: c.by, text: String(c.text || ''), created: +c.created || 0, edited: +c.edited || 0 }; }
function comments_(drawingId) {
  return rows_('댓글').list.filter(c => c.drawingId === drawingId && c.deleted !== 'true').map(commentOut_).sort((a, b) => a.created - b.created);
}
function addComment_(drawingId, pinId, text, me) {
  text = String(text || '').trim().slice(0, 1000);
  if (!drawingId || !pinId) throw new Error('핀을 찾을 수 없습니다');
  if (!text) throw new Error('댓글 내용을 적어 주세요');
  if ((pinDrawing_(pinId) || drawingId) !== drawingId) throw new Error('핀을 찾을 수 없습니다');
  const { sh } = rows_('댓글');
  writeRow_(sh, C_COLS, 0, { id: Utilities.getUuid(), drawingId: drawingId, pinId: pinId, by: me.name, text: text, created: Date.now(), deleted: 'false' });
  // 핀을 만든 사람과 앞서 댓글을 단 사람에게 알림
  const pl = rows_('핀').list, pr = pl.find(x => x.id === pinId), pin = pr ? pinOut_(pr) : null, all = comments_(drawingId).filter(c => c.pinId === pinId);
  const to = {}; if (pin && pin.by) to[pin.by] = 1; all.forEach(c => { to[c.by] = 1; }); delete to[me.name];
  const short = text.length > 60 ? text.slice(0, 60) + '…' : text;
  Object.keys(to).forEach(name => addNote_({ to: name, type: 'comment', from: me.name, drawingId: drawingId, pinId: pinId, text: (pin ? label_(pin, pl) : '') + '\n' + short }));
  return all;
}
function delComment_(id, me, req) {
  const { sh, list } = rows_('댓글');
  const c = list.find(x => x.id === id); if (!c) throw new Error('댓글이 없습니다');
  gate_(c.drawingId, me, req);
  if (c.by !== me.name && !me.admin) throw new Error('내 댓글만 지울 수 있습니다');
  c.deleted = 'true'; writeRow_(sh, C_COLS, c._row, c);
  return comments_(c.drawingId);
}
/* 댓글 수정: 쓴 사람만. 수정 시각을 남겨 '수정됨'으로 보인다 */
function editComment_(id, text, me, req) {
  text = String(text || '').trim().slice(0, 1000);
  if (!text) throw new Error('댓글 내용을 적어 주세요');
  const { sh, list } = rows_('댓글');
  const c = list.find(x => x.id === id && x.deleted !== 'true'); if (!c) throw new Error('댓글이 없습니다');
  gate_(c.drawingId, me, req);
  if (c.by !== me.name) throw new Error('내 댓글만 고칠 수 있습니다');
  if (String(sh.getRange(1, C_COLS.length, 1, 1).getValues()[0][0]) !== 'edited') sh.getRange(1, C_COLS.length, 1, 1).setValues([['edited']]);   // 예전 시트에 열 이름 추가
  if (c.text !== text) { c.text = text; c.edited = Date.now(); writeRow_(sh, C_COLS, c._row, c); }
  return comments_(c.drawingId);
}
/* 핀 호출: 고른 사람에게 '이 핀 좀 봐 주세요' 알림 (알림을 누르면 그 핀이 열린다)
   4.69: 협업 도면을 볼 수 없는 사람(초대받지 않은 사람)에게는 보내지 않고 outside 로 돌려준다 */
function who_(name, U) {
  U = U || rows_('사용자').list; const u = U.find(x => String(x.name).trim() === name);
  return { name: name, admin: !!(u && userOut_(u).admin) };
}
function callPin_(req, me) {
  const users = users_({ admin: true }), msg = String(req.text || '').trim().slice(0, 300), lb = String(req.label || '').slice(0, 40);
  const o = rows_('도면').list.find(x => x.id === req.drawingId), pins = rows_('핀').list, U = rows_('사용자').list;
  let sent = 0; const outside = [];
  (req.to || []).map(x => String(x || '').trim()).forEach(name => {
    if (!name || name === me.name || users.indexOf(name) < 0) return;
    if (o && !o.owner && !canSee_(o, who_(name, U), pins)) { outside.push(name); return; }
    addNote_({ to: name, type: 'call', from: me.name, drawingId: req.drawingId, pinId: req.pinId || '', text: lb + '\n' + msg }); sent++;
  });
  return { sent: sent, outside: outside };
}
/* 4.69 협업 제안: 초대 권한이 없는 사람이 '이 사람도 넣어 주세요'를 올린 사람(없으면 관리자들)에게 알림으로 보낸다 */
function suggestInvite_(req, me) {
  const o = rows_('도면').list.find(x => x.id === req.drawingId); if (!o || o.deleted === 'true' || o.owner) throw new Error('도면이 없습니다');
  const users = users_({ admin: true }), pins = rows_('핀').list, U = rows_('사용자').list;
  const names = (req.names || []).map(x => String(x || '').trim()).filter(n => n && users.indexOf(n) >= 0 && !canSee_(o, who_(n, U), pins));
  if (!names.length) return { sent: 0, to: [] };
  let to = o.by && users.indexOf(o.by) >= 0 ? [o.by] : rows_('사용자').list.filter(u => userOut_(u).admin).map(u => String(u.name).trim());
  to = to.filter(n => n && n !== me.name);
  const N = rows_('알림').list, txt = names.join(',') + '\n' + String(req.label || '').slice(0, 40);
  let sent = 0;
  to.forEach(t => {
    if (N.some(n => n.type === 'suggest' && n.to === t && n.drawingId === o.id && n.text === txt && n.read !== 'true')) return;   // 아직 안 읽은 같은 제안은 다시 보내지 않음
    addNote_({ to: t, type: 'suggest', from: me.name, drawingId: o.id, pinId: req.pinId || '', text: txt }); sent++;
  });
  return { sent: sent, to: to };
}
/* 문의·개선사항: 누구나 보내고, 관리자는 읽고 답장(답장은 보낸 사람에게 알림) */
function fbOut_(f) { return { id: f.id, from: f.from, kind: f.kind || '', text: String(f.text || ''), created: +f.created || 0, state: f.state || '', reply: String(f.reply || ''), repliedAt: +f.repliedAt || 0, repliedBy: f.repliedBy || '' }; }
function feedbacks_(me, all) {
  if (all && !me.admin) throw new Error('관리자만 볼 수 있습니다');
  return rows_('문의').list.filter(f => all || f.from === me.name).map(fbOut_).sort((a, b) => b.created - a.created).slice(0, 200);
}
function addFeedback_(kind, text, me) {
  text = String(text || '').trim().slice(0, 2000); if (!text) throw new Error('내용을 적어 주세요');
  kind = ['문의', '개선', '오류'].indexOf(kind) >= 0 ? kind : '문의';
  const { sh } = rows_('문의');
  writeRow_(sh, F_COLS, 0, { id: Utilities.getUuid(), from: me.name, kind: kind, text: text, created: Date.now(), state: 'new', reply: '', repliedAt: '', repliedBy: '' });
  const short = text.length > 60 ? text.slice(0, 60) + '…' : text;
  rows_('사용자').list.filter(u => userOut_(u).admin && String(u.name).trim() !== me.name).forEach(u => addNote_({ to: String(u.name).trim(), type: 'feedback', from: me.name, text: kind + '\n' + short }));
  return feedbacks_(me, false);
}
function replyFeedback_(id, text, me) {
  if (!me.admin) throw new Error('관리자만 답장할 수 있습니다');
  text = String(text || '').trim().slice(0, 2000); if (!text) throw new Error('답장 내용을 적어 주세요');
  const { sh, list } = rows_('문의'), f = list.find(x => x.id === id); if (!f) throw new Error('문의를 찾을 수 없습니다');
  f.reply = text; f.repliedAt = Date.now(); f.repliedBy = me.name; f.state = 'answered'; writeRow_(sh, F_COLS, f._row, f);
  const short = text.length > 80 ? text.slice(0, 80) + '…' : text, q = String(f.text || ''), qs = q.length > 30 ? q.slice(0, 30) + '…' : q;
  if (f.from !== me.name) addNote_({ to: f.from, type: 'reply', from: me.name, text: qs + '\n' + short });
  return feedbacks_(me, true);
}
/* 관리자: 가입한 모든 사람에게 '연습 도면 따라하기' 알림 */
function tourAll_(me) {
  if (!me.admin) throw new Error('관리자만 보낼 수 있습니다');
  const names = users_({});   // 승인 대기·사용 중지 계정은 빼고
  names.forEach(name => addNote_({ to: name, type: 'welcome', from: me.name, text: name + '님, 연습 도면으로 따라하기를 해 볼까요?' }));
  return names.length;
}
/* 내 알림 지우기: ids = 지울 알림 id 목록, 또는 'all' */
function delNotes_(me, ids) {
  const { sh, list } = rows_('알림'), all = ids === 'all', want = Array.isArray(ids) ? ids.map(String) : [];
  const rows = list.filter(n => n.to === me.name && (all || want.indexOf(String(n.id)) >= 0)).map(n => n._row).sort((a, b) => b - a);
  if (!rows.length) return;
  if (sh.getMaxRows() <= rows.length + 1) sh.insertRowsAfter(sh.getMaxRows(), rows.length);   // 머리줄만 남으면 행을 지울 수 없어 빈 행을 먼저 둔다
  rows.forEach(r => sh.deleteRow(r));
}
function respond_(noteId, accept, me) {
  const { sh, list } = rows_('알림');
  const n = list.find(x => x.id === noteId && x.to === me.name && x.type === 'invite'); if (!n) throw new Error('요청을 찾을 수 없습니다');
  if (n.state === 'pending') {
    n.state = accept ? 'accepted' : 'declined'; n.read = 'true'; writeRow_(sh, N_COLS, n._row, n);
    if (accept) {
      const D = rows_('도면'), o = D.list.find(x => x.id === n.drawingId); if (!o || o.deleted === 'true') throw new Error('도면이 삭제되었습니다');
      const m = names_(o.members); if (m.indexOf(me.name) < 0) { m.push(me.name); o.members = JSON.stringify(m); o.updated = Date.now(); writeRow_(D.sh, D_COLS, o._row, o); }
    }
  }
  return { id: n.id, state: n.state };
}
// 핀 사진을 드라이브에 먼저 저장하고 {k: 파일 id}를 돌려준다. 폴더 찾기·만들기만 잠깐 잠그고, 파일 저장은 잠금 없이
function savePhotos_(req, me) {
  const photos = req.photos || {}, keys = Object.keys(photos); if (!keys.length) return {};
  let folder;
  const lock = LockService.getScriptLock(); lock.waitLock(25000);
  try { const dname = (rows_('도면').list.find(o => o.id === req.drawingId) || {}).name || req.drawingId; folder = folder_(['사진', dname]); }
  finally { lock.releaseLock(); }
  const prefix = String(req.prefix || '핀').slice(0, 60), ids = {};
  keys.forEach((k, i) => {
    const blob = Utilities.newBlob(Utilities.base64Decode(photos[k]), 'image/jpeg', prefix + ' ' + (i + 1) + '.jpg');
    ids[k] = folder.createFile(blob).getId();
    CacheService.getScriptCache().put('up_' + ids[k], me.realName || me.name, 21600);
  });
  return ids;
}
function photo_(id) { return Utilities.base64Encode(DriveApp.getFileById(id).getBlob().getBytes()); }
/* 4.25 볼 때 화질: size(긴 변 px)를 주면 드라이브가 만들어 둔 작은 그림(미리보기)을 그 크기로 받아 보낸다.
   원본이 그보다 작거나, 미리보기가 아직 없거나, 실패하면 원본을 보낸다 (sz 0 = 원본) */
function photoSized_(id, size) {
  size = Math.round(+size || 0);
  if (size > 0) {
    try {
      const tok = ScriptApp.getOAuthToken(), h = { Authorization: 'Bearer ' + tok };
      const meta = JSON.parse(UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '?fields=thumbnailLink,imageMediaMetadata(width,height)', { headers: h, muteHttpExceptions: true }).getContentText());
      const im = meta.imageMediaMetadata || {}, W = Math.max(+im.width || 0, +im.height || 0);
      if (meta.thumbnailLink && (!W || W > size * 1.1)) {
        const r = UrlFetchApp.fetch(meta.thumbnailLink.replace(/=s\d+$/, '') + '=s' + size, { headers: h, muteHttpExceptions: true });
        if (r.getResponseCode() === 200) { const b = r.getBlob(); if (/^image\//.test(b.getContentType() || '')) return { data: Utilities.base64Encode(b.getBytes()), sz: size }; }
      }
    } catch (e) {}
  }
  return { data: photo_(id), sz: 0 };
}

function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* 배포 전 한 번 실행하면 시트·폴더를 만들고 권한을 승인받는다 */
/* ---------- 휴대폰 알림 (웹 푸시, FCM 중계) ----------
   시트 '푸시': 사람마다 기기 토큰. 알림이 생기면(addNote_) 받는 사람의 기기마다 FCM HTTP v1 으로 보낸다.
   필요한 것: 관리자 설정의 '휴대폰 알림' 칸(웹 앱 설정·VAPID 키·서비스 계정 키). 없으면 조용히 건너뛴다. */
const PU_COLS = ['token', 'name', 'ua', 'updated'];
function pushSheet_() {
  const ss = ss_(); let sh = ss.getSheetByName('푸시');
  if (!sh) { sh = ss.insertSheet('푸시'); sh.getRange(1, 1, 1, PU_COLS.length).setValues([PU_COLS]); sh.setFrozenRows(1); }
  const n = sh.getLastRow(), v = n < 2 ? [] : sh.getRange(2, 1, n - 1, PU_COLS.length).getValues();
  return { sh, list: v.map((r, i) => ({ token: String(r[0]), name: String(r[1]), ua: String(r[2]), updated: r[3], _row: i + 2 })) };
}
function pushToken_(token, on, ua, me) {
  token = String(token || '').trim(); if (!token) throw new Error('기기 토큰이 없습니다');
  const { sh, list } = pushSheet_(), o = list.find(x => x.token === token);
  if (!on) { if (o) sh.deleteRow(o._row); return 0; }
  writeRow_(sh, PU_COLS, o ? o._row : 0, { token: token, name: me.name, ua: String(ua || '').slice(0, 120), updated: Date.now() });   // 같은 기기를 다른 사람이 쓰면 새 사람으로
  return list.filter(x => x.name === me.name && x.token !== token).length + 1;
}
function pushAccess_() {
  const c = CacheService.getScriptCache(), hit = c.get('PUSH_AT'); if (hit) return hit;
  const sa = JSON.parse(PropertiesService.getScriptProperties().getProperty('PINS_PUSH_SA') || 'null'); if (!sa) return null;
  const b64 = x => Utilities.base64EncodeWebSafe(typeof x === 'string' ? Utilities.newBlob(x).getBytes() : x).replace(/=+$/, '');
  const now = Math.floor(Date.now() / 1000);
  const head = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' })), body = b64(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const sig = b64(Utilities.computeRsaSha256Signature(head + '.' + body, sa.private_key));
  const r = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', { method: 'post', muteHttpExceptions: true,
    payload: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: head + '.' + body + '.' + sig } });
  const j = JSON.parse(r.getContentText() || '{}'); if (!j.access_token) throw new Error('푸시 인증 실패: ' + r.getContentText().slice(0, 200));
  c.put('PUSH_AT', j.access_token, 3000); return j.access_token;
}
const PUSH_TITLE = { done: '조치 완료', doneinfo: '조치 후 내용', comment: '새 댓글', call: '핀 호출', invite: '협업 요청', suggest: '협업 제안', join: '가입 신청', feedback: '문의·개선사항', reply: '문의 답장', test: '핀톡 알림' };
function pushTo_(name, n) {
  const st = settings_(); if (!st.pushReady || !name) return 0;
  const { sh, list } = pushSheet_(), mine = list.filter(x => x.name === name); if (!mine.length) return 0;
  const at = pushAccess_(); if (!at) return 0;
  const sa = JSON.parse(PropertiesService.getScriptProperties().getProperty('PINS_PUSH_SA'));
  const D = n.drawingId ? rows_('도면').list.find(x => x.id === n.drawingId) : null;
  const title = (PUSH_TITLE[n.type] || '핀톡') + (n.from ? ' · ' + n.from : '');
  let lines = String(n.text || '').split('\n');
  if (n.type === 'doneinfo') lines = [lines[0] + ' 핀:', [lines[1] ? '조치 후 사진 ' + lines[1] + '장' : '', lines[2] ? '“' + lines[2] + '”' : ''].filter(Boolean).join(' · ')];
  const body = ((D && D.name ? D.name + ' ' : '') + lines.join(' ')).slice(0, 180);
  const reqs = mine.map(x => ({ url: 'https://fcm.googleapis.com/v1/projects/' + sa.project_id + '/messages:send', method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + at },
    payload: JSON.stringify({ message: { token: x.token, data: { title: title, body: body, type: String(n.type || ''), drawingId: String(n.drawingId || ''), pinId: String(n.pinId || ''), tag: String(n.drawingId || n.type || 'pintalk') },
      webpush: { headers: { Urgency: 'high', TTL: '86400' } } } }) }));
  const rs = UrlFetchApp.fetchAll(reqs); let sent = 0; const gone = [];
  rs.forEach((r, i) => { const c = r.getResponseCode(); if (c === 200) sent++; else if (c === 404 || /UNREGISTERED/.test(r.getContentText())) gone.push(mine[i]._row); else console.log('push ' + c + ' ' + r.getContentText().slice(0, 200)); });
  gone.sort((a, b) => b - a).forEach(row => sh.deleteRow(row));   // 앱을 지운 기기 등 죽은 토큰 정리
  return sent;
}
function setup() { ss_(); folder_([]); Logger.log('시트: ' + ss_().getUrl()); }

/* 4.76 번역: 앱 언어가 영어·중국어일 때 핀 내용·조치 코멘트·댓글을 구글 번역(LanguageApp)으로 바꿔 준다.
   원문은 바꾸지 않는다. 같은 글은 6시간 동안 캐시에서 바로 돌려준다. */
function translate_(texts, to) {
  const T = { 'en': 'en', 'zh-CN': 'zh-CN' }[String(to || '')];
  if (!T) throw new Error('지원하지 않는 언어입니다');
  const list = (Array.isArray(texts) ? texts : []).slice(0, 60).map(t => String(t || '').slice(0, 3000));
  const cache = CacheService.getScriptCache();
  const key = t => 'tr:' + T + ':' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, t, Utilities.Charset.UTF_8));
  const keys = list.map(key), hit = keys.length ? cache.getAll(keys) : {}, put = {};
  const out = list.map((t, i) => {
    if (!t.trim()) return '';
    if (hit[keys[i]] != null) return hit[keys[i]];
    try { const r = LanguageApp.translate(t, '', T); put[keys[i]] = r; return r; }
    catch (e) { return null; }
  });
  try { if (Object.keys(put).length) cache.putAll(put, 21600); } catch (e) {}
  return out;
}
