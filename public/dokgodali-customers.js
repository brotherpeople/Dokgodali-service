/* 관리자 화면: 고객 관리 · 통관 번호 관리 탭 (dokgodali-admin.html 전용).
   DB: sql/customers.sql (고객 번호·진행 상태), sql/customs.sql (통관품목·키워드).
   admin.html의 sb, state, escapeHtml, jsArg, uiAlert, uiConfirm, showToast, loadDataFromSupabase를 쓴다.

   고객 관리 표는 엑셀·노션처럼 칸 단위로 다룬다.
   - 칸을 누르면 선택, 더블클릭·Enter·글자 입력으로 바로 고친다. Enter 저장(아래 칸으로), Tab 오른쪽, Esc 취소, 방향키 이동.
   - 값은 신청서(payload)에서 자동으로 읽고, 관리자가 고친 값은 requests.admin_fields에 따로 저장한다
     (신청서 원본은 그대로. 칸을 비우면 다시 신청서 값이 보인다).
   - 번호 칸을 고치면 겹치는 기존 번호를 뒤로 민다 (set_case_no). 94를 주면 기존 94 → 95.
   - 진행상태 칸을 누르면 목록이 열리고, 거기서 상태를 고르거나 추가·이름 변경·구분 변경·삭제한다. */

const CUST_GROUPS = { todo: 'To-do', in_progress: 'In progress', complete: 'Complete' };

// 표의 칸: key = admin_fields 키, auto = 신청서에서 읽는 값
const CUST_COLUMNS = {
  delivery: [
    { key: 'name', label: '이름', auto: (r, p) => p.customerNameEn || p.customerName || r.customer_name },
    { key: '__stage', label: '진행상태' },
    { key: 'pickupDate', label: '픽업일', type: 'date', auto: (r, p) => p.scheduleDate },
    { key: 'returnDate', label: '귀국일/ 이사짐통관서류 요청', type: 'date', auto: (r, p) => p.entryDate },
    { key: 'ffmDate', label: '프푸 배송일', type: 'date' },
    { key: 'note', label: '비고', wide: true },
  ],
  moving: [
    { key: 'name', label: '이름', auto: (r) => r.customer_name },
    { key: '__stage', label: '진행상태' },
    { key: 'moveDate', label: '이사날짜', type: 'date', auto: (r, p) => p.movingDate },
    { key: 'phone', label: '연락처', auto: (r) => r.customer_phone },
    { key: 'email', label: '이메일', auto: (r) => r.customer_email },
    { key: 'address', label: '거주등록주소', wide: true, auto: (r, p) => p.originAddress },
    { key: 'source', label: '연락한 경로' },
    { key: 'angebotNo', label: '견적서', auto: (r) => r.angebot_no },
    { key: 'receiptNo', label: '영수증' },
    { key: 'total', label: '총금액', auto: (r, p) => (p.total != null ? `€${Number(p.total).toFixed(2)}` : '') },
    { key: 'destination', label: '도착지', wide: true, auto: (r, p) => (p.destTBD ? '' : p.destAddress) },
    { key: 'note', label: '비고', wide: true },
  ],
};

const cust = {
  type: 'delivery',
  search: '',
  stageFilter: '',
  stages: [],
  loaded: false,
  lastSig: '',
  sel: null, // { id, key } 선택된 칸
  editing: false,
  pop: null, // 진행상태 목록이 열린 요청 id
  popEdit: null, // 목록에서 고치는 중인 상태 id
  popQuery: '',
  busy: false,
  settings: { delivery: {}, moving: {} }, // sheet_settings.config (열 폭·이름·추가한 열·숨긴 열, 관리자 공유)
  view: JSON.parse(localStorage.getItem('dokgodali-sheet-view') || '{}'), // 정렬·필터 (이 브라우저에만)
  menu: null, // 열 메뉴가 열린 열 key
};
const CUST_ICONS = {
  up: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13V3M4 7l4-4 4 4"/></svg>',
  down: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v10M4 9l4 4 4-4"/></svg>',
  eyeOff: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/><path d="M2.5 13.5l11-11"/></svg>',
  trash: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.7 9h6.6l.7-9"/></svg>',
  plus: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 3v10M3 8h10"/></svg>',
};
const CUST_DEFAULT_WIDTH = { __case: 110, name: 160, __stage: 190, date: 115, wide: 260, other: 130 };
const custView = (type = cust.type) => (cust.view[type] = cust.view[type] || { sort: null, filters: {} });
const saveCustView = () => localStorage.setItem('dokgodali-sheet-view', JSON.stringify(cust.view));

const custPayload = (r) => r.payload || {};
// 모든 열 (숨긴 열 포함): 기본 열 + 관리자가 추가한 열. 열 이름은 바꾼 이름이 우선.
function custAllCols(type = cust.type) {
  const conf = cust.settings[type] || {};
  const labels = conf.labels || {};
  const base = [{ key: '__case', label: type === 'delivery' ? '박스 번호' : '고객번호' }, ...CUST_COLUMNS[type]];
  const extra = (conf.columns || []).map((c) => ({ key: c.key, label: c.label, type: c.kind === 'date' ? 'date' : undefined, custom: true }));
  const all = [...base, ...extra].map((c) => ({ ...c, label: labels[c.key] || c.label }));
  // 관리자가 끌어서 바꾼 순서 (order에 없는 열은 원래 순서대로 뒤에)
  const order = conf.order || [];
  const rank = (c) => { const i = order.indexOf(c.key); return i < 0 ? order.length + all.indexOf(c) : i; };
  return all.sort((a, b) => rank(a) - rank(b));
}
const custCols = (type = cust.type) => custAllCols(type).filter((c) => !((cust.settings[type] || {}).hidden || []).includes(c.key));
function custWidth(c) {
  const w = ((cust.settings[cust.type] || {}).widths || {})[c.key];
  if (w) return w;
  return CUST_DEFAULT_WIDTH[c.key] || (c.type === 'date' ? CUST_DEFAULT_WIDTH.date : c.wide ? CUST_DEFAULT_WIDTH.wide : CUST_DEFAULT_WIDTH.other);
}
async function saveSheetSettings(type = cust.type) {
  const { error } = await sb.from('sheet_settings').upsert({ type, config: cust.settings[type] || {}, updated_at: new Date().toISOString() });
  if (error) uiAlert('열 설정 저장 오류: ' + error.message);
}
function custAuto(r, col) {
  return col.auto ? String(col.auto(r, custPayload(r)) ?? '') : '';
}
function custValue(r, col) {
  if (col.key === '__case') return r.case_no || '';
  const admin = r.admin_fields || {};
  if (admin[col.key] != null && admin[col.key] !== '') return String(admin[col.key]);
  return custAuto(r, col);
}
const custEmail = (r) => custValue(r, { key: 'email', auto: (x) => x.customer_email }).trim().toLowerCase();
const custGroupIndex = (g) => Object.keys(CUST_GROUPS).indexOf(g);
const custStages = (type = cust.type) => cust.stages.filter((s) => s.type === type).sort((a, b) => custGroupIndex(a.grp) - custGroupIndex(b.grp) || a.sort - b.sort || a.id - b.id);
const custDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v.replace(/^(\d{4})-0?(\d+)-0?(\d+)$/, '$1. $2. $3.') : v);
const custRowsCache = { list: [] };

async function loadCustomerMeta() {
  const [{ data, error }, settings] = await Promise.all([sb.from('request_stages').select('*'), sb.from('sheet_settings').select('*')]);
  if (error) throw new Error(error.message);
  cust.stages = (data || []).filter((s) => s.active !== false);
  (settings.data || []).forEach((row) => (cust.settings[row.type] = row.config || {}));
  cust.loaded = true;
}

const custFilterEmpty = (f) => f == null || (Array.isArray(f) ? !f.length : typeof f === 'object' ? !f.from && !f.to : !String(f).trim());
function custRows() {
  const type = cust.type;
  const stageById = Object.fromEntries(cust.stages.map((s) => [s.id, s]));
  const q = cust.search.trim().toLowerCase();
  const view = custView();
  const cols = custAllCols(type);
  const colOf = (key) => cols.find((c) => c.key === key);
  const stageRank = (r) => { const s = stageById[r.stage_id]; return s ? custGroupIndex(s.grp) * 100000 + s.sort : 1e9; };
  const caseRank = (r) => (r.case_start == null ? 1e9 : r.case_start);
  let rows = state.requests
    .filter((r) => r.type === type)
    .filter((r) => !q || cols.some((c) => custValue(r, c).toLowerCase().includes(q)) || custEmail(r).includes(q) || (stageById[r.stage_id]?.name || '').toLowerCase().includes(q));
  // 열 필터: 진행상태는 고른 상태들 중 하나, 나머지는 글자 포함 (빈 칸만 보기: '(빈 칸)')
  Object.entries(view.filters || {}).forEach(([key, f]) => {
    if (key === '__stage') {
      if (Array.isArray(f) && f.length) rows = rows.filter((r) => f.includes(r.stage_id == null ? 'none' : r.stage_id));
      return;
    }
    const col = colOf(key);
    if (!col || custFilterEmpty(f)) return;
    if (typeof f === 'object') { // 날짜 기간 (YYYY-MM-DD 글자 비교)
      rows = rows.filter((r) => { const v = custValue(r, col); return v && (!f.from || v >= f.from) && (!f.to || v <= f.to); });
      return;
    }
    const t = String(f).trim().toLowerCase();
    rows = rows.filter((r) => (t === '(빈 칸)' ? !custValue(r, col) : (col.type === 'date' ? custDate(custValue(r, col)) + ' ' + custValue(r, col) : custValue(r, col)).toLowerCase().includes(t)));
  });
  const sort = view.sort && colOf(view.sort.key) ? view.sort : { key: '__case', dir: 1 };
  const col = colOf(sort.key);
  const val = (r) => (sort.key === '__case' ? caseRank(r) : sort.key === '__stage' ? stageRank(r) : custValue(r, col).toLowerCase());
  return rows.sort((a, b) => {
    const va = val(a), vb = val(b);
    // 빈 칸은 정렬 방향과 상관없이 맨 아래
    if (va === '' || vb === '') return (va === '') - (vb === '');
    const cmp = typeof va === 'number' ? va - vb : va.localeCompare(vb, 'ko', { numeric: true }); // 'Name 9' < 'Name 10'
    return cmp * sort.dir || String(a.created_at).localeCompare(String(b.created_at));
  });
}

const stageChip = (s) => (s ? `<span class="st-chip st-${s.grp}">${escapeHtml(s.name)}</span>` : '');

// 10초마다 다시 그리는데, 고치는 중이거나 데이터가 그대로면 건너뛴다.
async function renderCustomersTab(force) {
  const root = document.getElementById('admin-customers-section');
  if (!cust.loaded) {
    root.innerHTML = '<div class="cust-empty">불러오는 중…</div>';
    try {
      await loadCustomerMeta();
    } catch (error) {
      root.innerHTML = `<div class="cust-empty">고객 관리 정보를 불러오지 못했습니다: ${escapeHtml(error.message)}<br>sql/customers.sql을 실행했는지 확인해 주세요.</div>`;
      return;
    }
    force = true;
  }
  if (!force && (cust.editing || cust.pop || cust.busy || cust.menu)) return;
  const sig = JSON.stringify([cust.type, cust.search, cust.stageFilter, cust.stages, state.requests.map((r) => [r.id, r.case_no, r.stage_id, r.admin_fields, r.payload, r.angebot_no])]);
  if (!force && sig === cust.lastSig) return;
  cust.lastSig = sig;
  cust.editing = false;

  const type = cust.type;
  const cols = custCols(type);
  const stages = custStages(type);
  const stageById = Object.fromEntries(cust.stages.map((s) => [s.id, s]));
  const rows = custRows();
  custRowsCache.list = rows;

  const view = custView();
  const allCols = custAllCols(type);
  const hiddenCols = allCols.filter((c) => !cols.some((x) => x.key === c.key));
  const filterChips = Object.entries(view.filters || {}).map(([key, f]) => {
    const col = allCols.find((c) => c.key === key);
    if (!col || custFilterEmpty(f)) return '';
    const text = Array.isArray(f) ? f.map((id) => (id === 'none' ? '(빈 칸)' : stages.find((s) => s.id === id)?.name || '')).join(', ')
      : typeof f === 'object' ? `${f.from ? custDate(f.from) : ''} ~ ${f.to ? custDate(f.to) : ''}` : f;
    return `<span class="f-chip"><button onclick="openColMenu(${jsArg(key)})">${escapeHtml(col.label)}: ${escapeHtml(text)}</button><button title="필터 지우기" onclick="setColFilter(${jsArg(key)}, null)">×</button></span>`;
  }).join('');
  const sortChip = view.sort && allCols.find((c) => c.key === view.sort.key) && !(view.sort.key === '__case' && view.sort.dir === 1)
    ? `<span class="f-chip"><button onclick="openColMenu(${jsArg(view.sort.key)})">정렬: ${escapeHtml(allCols.find((c) => c.key === view.sort.key).label)} ${view.sort.dir > 0 ? '↑' : '↓'}</button><button title="정렬 해제" onclick="setColSort(null)">×</button></span>` : '';
  const sheetEl = document.getElementById('cust-sheet');
  const scroll = sheetEl ? [sheetEl.scrollTop, sheetEl.scrollLeft] : null;
  const winScroll = window.scrollY;

  const cell = (r, c) => {
    const sel = cust.sel && cust.sel.id === r.id && cust.sel.key === c.key ? ' is-sel' : '';
    const attrs = `data-id="${escapeHtml(r.id)}" data-key="${c.key}" tabindex="-1"`;
    if (c.key === '__stage') return `<td class="c-stage${sel}" ${attrs}>${stageChip(stageById[r.stage_id])}</td>`;
    const v = custValue(r, c);
    if (c.key === '__case') {
      return `<td class="c-no${sel}" ${attrs}><span class="c-no-text">${escapeHtml(v)}</span><button class="open-btn" title="신청 내용 보기" onclick="event.stopPropagation(); openCustomerDetail(${jsArg(r.id)})">열기</button></td>`;
    }
    const overridden = (r.admin_fields || {})[c.key] != null && (r.admin_fields || {})[c.key] !== '' && custAuto(r, c) !== '';
    return `<td class="${c.key === '__case' ? 'c-no' : ''}${c.wide ? ' c-wide' : ''}${overridden ? ' is-override' : ''}${sel}" ${attrs} title="${escapeHtml(overridden ? `${v} (신청서: ${custAuto(r, c) || '없음'})` : v)}">${escapeHtml(c.type === 'date' ? custDate(v) : v)}</td>`;
  };

  root.innerHTML = `
    <div class="cust-toolbar">
      <div class="cust-seg">
        <button class="${type === 'delivery' ? 'active' : ''}" onclick="setCustomerType('delivery')">한국배송</button>
        <button class="${type === 'moving' ? 'active' : ''}" onclick="setCustomerType('moving')">이사</button>
      </div>
      <input class="cust-input cust-search" type="search" placeholder="검색" value="${escapeHtml(cust.search)}" oncompositionend="this.dispatchEvent(new Event('input'))" oninput="if (event.isComposing) return; cust.search = this.value; renderCustomersTab(true); const el = document.querySelector('.cust-search'); el.focus(); el.setSelectionRange(el.value.length, el.value.length);">
      ${sortChip}${filterChips}
      <span class="cust-count">${rows.length}건</span>
      ${hiddenCols.length ? `<button class="tb-btn" onclick="openHiddenMenu(this)">숨긴 열 ${hiddenCols.length}개</button>` : ''}
    </div>
    <div class="cust-sheet" id="cust-sheet">
      <table class="sheet" style="width:${cols.reduce((sum, c) => sum + custWidth(c), 0) + 36}px">
        <colgroup>${cols.map((c) => `<col data-col="${c.key}" style="width:${custWidth(c)}px">`).join('')}<col style="width:36px"></colgroup>
        <thead><tr>${cols.map((c) => {
          const active = (view.sort && view.sort.key === c.key && !(c.key === '__case' && view.sort.dir === 1)) || !custFilterEmpty((view.filters || {})[c.key]);
          return `<th data-col="${c.key}" class="${active ? 'is-active' : ''}"><button class="th-btn" onclick="openColMenu(${jsArg(c.key)})">${escapeHtml(c.label)}${view.sort && view.sort.key === c.key && !(c.key === '__case' && view.sort.dir === 1) ? (view.sort.dir > 0 ? ' ↑' : ' ↓') : ''}</button><span class="th-resize" data-resize="${c.key}"></span></th>`;
        }).join('')}<th class="c-add"><button title="열 추가" onclick="addCustomColumn()">＋</button></th></tr></thead>
        <tbody>
          ${rows.map((r) => `<tr>${cols.map((c) => cell(r, c)).join('')}<td class="c-add"></td></tr>`).join('')}
          <tr class="sheet-add"><td colspan="${cols.length + 1}"><button onclick="addCustomerRow()">＋ 새로 만들기</button></td></tr>
        </tbody>
      </table>
    </div>`;
  const sheet = document.getElementById('cust-sheet');
  sheet.addEventListener('click', custSheetClick);
  sheet.addEventListener('dblclick', custSheetDblClick);
  sheet.addEventListener('keydown', custSheetKey);
  sheet.addEventListener('mousedown', custResizeStart);
  // 다시 그려도 보던 위치 그대로 (진행상태·칸 저장 후 맨 위로 튀던 문제)
  if (scroll) [sheet.scrollTop, sheet.scrollLeft] = scroll;
  window.scrollTo(0, winScroll);
  // 선택 칸으로 포커스를 되돌리되, 열 메뉴·검색칸에서 입력 중이면 그대로 둔다
  const active = document.activeElement;
  if (cust.sel && (!active || active === document.body || sheet.contains(active))) {
    const td = custCell(cust.sel.id, cust.sel.key);
    if (td) td.focus({ preventScroll: true });
  }
}

function custCell(id, key) {
  return [...document.querySelectorAll('#cust-sheet td[data-id]')].find((td) => td.dataset.id === id && td.dataset.key === key);
}
function custSelect(td) {
  document.querySelectorAll('#cust-sheet td.is-sel').forEach((x) => x.classList.remove('is-sel'));
  if (!td) { cust.sel = null; return; }
  td.classList.add('is-sel');
  td.focus({ preventScroll: true });
  td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  cust.sel = { id: td.dataset.id, key: td.dataset.key };
}
function custSheetClick(e) {
  const td = e.target.closest('td[data-id]');
  if (!td || td.querySelector('input')) return;
  custSelect(td);
  if (td.dataset.key === '__stage') openStagePop(td);
}
function custSheetDblClick(e) {
  const td = e.target.closest('td[data-id]');
  if (td && td.dataset.key !== '__stage') custStartEdit(td);
}
function custMove(td, dr, dc) {
  const tr = td.parentElement;
  const cells = [...tr.querySelectorAll('td[data-id]')];
  const ci = cells.indexOf(td) + dc;
  if (dc) return cells[ci] ? custSelect(cells[ci]) : null;
  let row = dr > 0 ? tr.nextElementSibling : tr.previousElementSibling;
  while (row && !row.querySelector('td[data-id]')) row = dr > 0 ? row.nextElementSibling : row.previousElementSibling;
  if (row) custSelect(row.querySelectorAll('td[data-id]')[cells.indexOf(td)]);
}
function custSheetKey(e) {
  const td = e.target.closest('td[data-id]');
  if (!td || cust.editing || cust.pop) return;
  const moves = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], Tab: [0, e.shiftKey ? -1 : 1] };
  if (moves[e.key]) { e.preventDefault(); custMove(td, ...moves[e.key]); return; }
  if (e.key === 'Enter' || e.key === 'F2') {
    e.preventDefault();
    if (td.dataset.key === '__stage') openStagePop(td);
    else custStartEdit(td);
    return;
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && td.dataset.key !== '__stage') {
    e.preventDefault();
    custSave(td, '');
    return;
  }
  // 글자를 치면 엑셀처럼 바로 새 값으로 고치기 시작
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && td.dataset.key !== '__stage') {
    const col = custCols(cust.type).find((c) => c.key === td.dataset.key);
    if (col && col.type === 'date') return;
    e.preventDefault();
    custStartEdit(td, e.key);
  }
}

function custStartEdit(td, initial) {
  const r = state.requests.find((x) => x.id === td.dataset.id);
  const col = custCols(cust.type).find((c) => c.key === td.dataset.key);
  if (!r || !col || col.readonly) return;
  custSelect(td);
  cust.editing = true;
  const current = custValue(r, col);
  td.innerHTML = `<input class="cell-input" type="${col.type === 'date' ? 'date' : 'text'}" value="${escapeHtml(initial != null ? initial : current)}">`;
  const input = td.querySelector('input');
  input.focus();
  if (initial == null && input.type === 'text') input.select();
  let done = false;
  const finish = async (save, move) => {
    if (done) return;
    done = true;
    cust.editing = false;
    if (save && input.value.trim() !== current) await custSave(td, input.value.trim());
    else renderCustomersTab(true);
    const next = custCell(td.dataset.id, td.dataset.key);
    if (next && move) custMove(next, ...move);
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true, [1, 0]); }
    else if (e.key === 'Tab') { e.preventDefault(); finish(true, [0, e.shiftKey ? -1 : 1]); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
}

async function custSave(td, value) {
  const id = td.dataset.id;
  const key = td.dataset.key;
  const r = state.requests.find((x) => x.id === id);
  if (!r) return;
  cust.busy = true;
  try {
    if (key === '__case') {
      const { data, error } = await sb.rpc('set_case_no', { p_id: id, p_case_no: value });
      if (error) {
        const msg = /invalid_case_no/.test(error.message)
          ? `번호 모양이 맞지 않습니다. 예: ${cust.type === 'delivery' ? 'K0301, K0301-05' : '2169'}`
          : error.message;
        return uiAlert('번호 저장 오류: ' + msg);
      }
      if (data && data.moved) showToast(`겹치는 ${data.moved}건의 번호를 뒤로 밀었습니다.`);
    } else {
      const col = custCols(cust.type).find((c) => c.key === key);
      const admin = { ...(r.admin_fields || {}) };
      // 신청서 값과 같거나 비우면 관리자 값을 지운다 (신청서 값이 다시 보인다)
      if (!value || value === custAuto(r, col)) delete admin[key];
      else admin[key] = value;
      const { error } = await sb.from('requests').update({ admin_fields: admin }).eq('id', id);
      if (error) return uiAlert('저장 오류: ' + error.message);
      r.admin_fields = admin;
    }
    await loadDataFromSupabase();
  } finally {
    cust.busy = false;
    renderCustomersTab(true);
  }
}

function setCustomerType(type) {
  cust.type = type;
  cust.sel = null;
  renderCustomersTab(true);
}

// 새 행: 다음 번호를 자동으로 받고, 이름 칸을 바로 고치기 시작한다. 번호는 번호 칸에서 바꾼다.
async function addCustomerRow() {
  const id = 'man-' + Date.now();
  const { error } = await sb.from('requests').insert({
    id,
    type: cust.type,
    status: 'confirmed', // 스케줄 페이지 '신규 요청'에 뜨지 않게
    summary: '관리자가 직접 추가',
    payload: { manual: true, boxCount: 1 },
  });
  if (error) return uiAlert('추가 오류: ' + error.message);
  await loadDataFromSupabase();
  cust.search = '';
  custView().filters = {}; // 새 행이 필터에 가려지지 않게
  saveCustView();
  cust.sel = { id, key: 'name' };
  await renderCustomersTab(true);
  const td = custCell(id, 'name');
  if (td) custStartEdit(td);
}

async function deleteCustomerRow(id) {
  const r = state.requests.find((x) => x.id === id);
  const label = `${r && r.case_no ? r.case_no + ' ' : ''}${r ? custValue(r, CUST_COLUMNS[r.type][0]) : ''}`.trim();
  const fromForm = r && !id.startsWith('man-');
  if (!(await uiConfirm(`${label} 건을 지웁니다.${fromForm ? '\n고객이 보낸 신청 내용도 함께 지워지며' : ''} 되돌릴 수 없습니다.`, { title: '이 건을 지울까요?', okText: '지우기', danger: true }))) return;
  const { error } = await sb.from('requests').delete().eq('id', id);
  if (error) return uiAlert('삭제 오류: ' + error.message);
  closeCustModal();
  await loadDataFromSupabase();
  renderCustomersTab(true);
  showToast('지웠습니다.');
}

// ---- 상세 팝업: 번호 칸의 '열기' (스케줄 페이지 '신규 요청'의 상세와 같은 내용) ----
// 통관품목 키워드 (사용 중인 품목만). 통관 번호 관리 탭과 같은 데이터를 쓴다.
async function custCustomsKeywords() {
  if (!customs.loaded) {
    try { await loadCustoms(); } catch (error) { console.warn('통관 키워드를 불러오지 못했습니다:', error.message); return []; }
  }
  const active = new Set(customs.items.filter((i) => i.active !== false).map((i) => i.code));
  return customs.keywords.filter((k) => active.has(k.code));
}
const custCustomsName = (code) => (customs.items.find((i) => i.code === code) || {}).name || '';

async function openCustomerDetail(id) {
  const r = state.requests.find((x) => x.id === id);
  if (!r) return;
  cust.keywords = await custCustomsKeywords();
  const name = custValue(r, CUST_COLUMNS[r.type][0]);
  const created = r.created_at ? new Date(r.created_at).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' }) : '';
  const body = r.id.startsWith('man-')
    ? `<p class="rd-muted">관리자가 직접 추가한 건이라 신청서 내용이 없습니다.</p>`
    : custDetailHtml(r);
  custModal(
    `${r.type === 'moving' ? '이사' : '한국배송'} ${escapeHtml(r.case_no || '')} · ${escapeHtml(name || '-')}`,
    `<div class="rd-muted" style="margin-bottom:8px">${r.id.startsWith('man-') ? '직접 추가' : '신청'} ${escapeHtml(created)}${r.edit_count ? ` · 고객이 ${r.edit_count}회 수정` : ''}</div>${body}`,
    `<button class="btn btn-danger-outline btn-sm" style="margin-right:auto" onclick="deleteCustomerRow(${jsArg(r.id)})">삭제</button>${r.type === 'delivery' && !r.id.startsWith('man-') ? `
      ${r.angebot ? `<button class="btn btn-secondary btn-sm" onclick="downloadAngebot(${jsArg(r.id)})">견적서 PDF (${escapeHtml(r.angebot_no || '')})</button>` : ''}
      <button class="btn btn-secondary btn-sm" onclick="openAngebotEditor(${jsArg(r.id)})">${r.angebot ? '견적서 다시 발행' : '견적서 발행'}</button>
      <button class="btn btn-primary btn-sm" onclick="exportRequestXlsx(${jsArg(r.id)})">엑셀 내보내기</button>` : ''}`,
  );
  document.querySelector('#cust-modal .modal-dialog').classList.add('cust-detail');
}

const custIsHttp = (url) => /^https?:\/\//i.test(String(url || '').trim());
function custDetailRow(label, value) {
  return value === undefined || value === null || value === '' ? '' : `<div class="request-detail-row"><span>${label}</span><strong>${value}</strong></div>`;
}
// 고객이 적은 값이 그대로 들어오므로 전부 escapeHtml을 거친다.
function custDetailHtml(r) {
  const p = r.payload || {};
  const e = escapeHtml;
  if (r.type === 'moving') {
    const timeLabel = { morning: '오전 (08:00~12:00)', afternoon: '오후 (12:00~17:00)', evening: '저녁 (17:00~20:00)' }[p.movingTime] || p.movingTime;
    return `<div class="rd"><section class="rd-group">${[
      custDetailRow('이사 예정일', p.movingDate && e(`${p.movingDate} · ${timeLabel || ''}`)),
      custDetailRow('이삿짐', e((p.items || []).map((i) => `${i.name} ${i.qty}개`).join(', '))),
      custDetailRow('차량', e(p.vanModel)),
      custDetailRow('작업 인원', p.team && e(`${p.team}명`)),
      custDetailRow('상차지', p.originAddress && e(`${p.originAddress} (${p.originFloor}층 · 엘베 ${p.originElevator === 'yes' ? '있음' : '없음'})`)),
      custDetailRow('하차지', p.destTBD ? '미정' : (p.destAddress && e(`${p.destAddress} (${p.destFloor}층 · 엘베 ${p.destElevator === 'yes' ? '있음' : '없음'})`))),
      custDetailRow('견적 금액', p.total != null && `€${Number(p.total).toFixed(2)}`),
      custDetailRow('이름', e(r.customer_name)),
      custDetailRow('연락처', e(r.customer_phone)),
      custDetailRow('이메일', e(r.customer_email)),
    ].join('')}</section></div>`;
  }
  const euro = (n) => (n != null && n !== '' ? `€${Number(n).toFixed(2)}` : '-');
  const day = (d) => {
    if (!d) return '';
    const t = new Date(d + 'T00:00:00');
    return isNaN(t) ? d : `${t.getMonth() + 1}/${t.getDate()}(${'일월화수목금토'[t.getDay()]})`;
  };
  const CATEGORY = { health: '건강기능식품', formula: '분유', alcohol: '주류' };
  const boxes = p.boxes || [];
  const t = p.quoteTotals || {};
  const items = boxes.flatMap((b) => b.items || []);
  const region = p.pickupRegion ? `${p.pickupRegion.zip || ''} ${p.pickupRegion.city || ''}`.trim() : '';
  const customsLabel = { ecommerce: '전자상거래', general: '일반통관' }[p.customsType] || p.customsType || '-';
  const stat = (label, value, sub) => `<div><dt>${label}</dt><dd>${value}${sub ? `<small>${sub}</small>` : ''}</dd></div>`;
  const summary = `<dl class="rd-summary">
    ${stat('픽업', e([day(p.scheduleDate), p.methodName].filter(Boolean).join(' ') || '-'), [e([p.scheduleTime, p.method === 'region' && region].filter(Boolean).join(' · ')), ...(p.scheduleAlternatives || []).map((a, i) => e(`${i + 2}순위 ${[day(a.date), a.time].filter(Boolean).join(' ')}`))].filter(Boolean).join('<br>'))}
    ${stat('예상 배송비', euro(p.estimatedTotal))}
    ${stat('화물', boxes.length ? `${boxes.length}박스 · ${e(p.chargeableKg)}kg` : '-', boxes.length ? `신고가 ${euro(p.declaredTotal)}` : '')}
    ${stat('통관', e(customsLabel), p.deliveryUndecided ? '' : e(p.customsCode || '고유부호 없음'))}
  </dl>`;
  const link = (url, label) => (custIsHttp(url) ? `<a href="${e(url)}" target="_blank" rel="noopener">${label}</a>` : url ? `${label}: ${e(url)}` : '');
  const Caution = window.DokgodaliCaution;
  const boxRows = boxes.map((b, i) => {
    const q = b.quote || {};
    const flags = [q.isOverweight && '중량 초과', q.isOversize && '규격 초과', b.carrier && '캐리어'].filter(Boolean).join(', ');
    const itemLines = (b.items || []).map((it) => {
      const extra = [it.brand, it.color, it.size].filter((v) => v && String(v).trim() !== '-').join(', ');
      const links = [link(it.productUrl, '상품'), link(it.imageUrl, '이미지')].filter(Boolean).join(' · ');
      const category = CATEGORY[it.category];
      const cautions = Caution ? (it.cautionFlags || Caution.match(it.nameEn)).map((k) => `<span class="rd-flag rd-caution">${Caution.LABELS[k]}</span>`).join('') : '';
      const m = window.DokgodaliExport.matchCustomsCode(it.nameEn, cust.keywords);
      const code = m ? `<span class="rd-code" title="키워드 '${e(m.keyword)}'로 찾음">통관 ${e(m.code)} ${e(custCustomsName(m.code))}</span>` : '<span class="rd-code is-none">통관 번호 없음</span>';
      return `${cautions}${category ? `[${category}] ` : ''}${e(it.nameEn)}${extra ? ` (${e(extra)})` : ''} ×${e(it.quantity)}, ${euro(it.unitPrice)}${it.isNew ? ', 신상품' : ''}${links ? ' — ' + links : ''} ${code}`;
    }).join('<br>');
    return `<tr class="rd-box"><td>${i + 1}. ${e(b.length)}×${e(b.width)}×${e(b.height)}cm${flags ? `<span class="rd-flag">${flags}</span>` : ''}</td><td class="rd-num rd-weight">${e(b.weight)}kg</td><td class="rd-num">${e(q.chargeable)}kg</td><td class="rd-num">${euro(q.total)}</td></tr>`
      + (itemLines ? `<tr class="rd-items"><td colspan="4">${itemLines}</td></tr>` : '');
  }).join('');
  const boxSection = boxes.length
    ? `<section class="rd-group"><h4 class="rd-gtitle">박스 ${boxes.length}개 · 물품 ${items.length}종</h4><table class="rd-boxes"><tr><th>규격</th><th class="rd-num rd-weight">실중량</th><th class="rd-num">청구</th><th class="rd-num">운임</th></tr>${boxRows}</table></section>`
    : '';
  const line = (text, muted = true) => (text ? `<p${muted ? ' class="rd-muted"' : ''}>${text}</p>` : '');
  const pickup = p.method === 'dropoff'
    ? line('접수처 방문', false)
    : line(e(p.pickupAddress || region || '-'), false) + line(p.pickupKlingel && `초인종 ${e(p.pickupKlingel)}`);
  const recipientName = [p.recipientNameKo, p.recipientNameEn && `(${p.recipientNameEn})`].filter(Boolean).join(' ');
  const destination = p.deliveryUndecided
    ? line('미정', false)
    : line(e(recipientName || '-'), false)
      + line(e([p.recipientPhone, p.recipientEmail].filter(Boolean).join(' · ')))
      + line(e(`${p.deliveryZip || ''} ${p.deliveryAddress || ''} ${p.deliveryAddressDetail || ''}`.trim()))
      + line(e([p.deliveryAddressEn, p.deliveryAddressDetailEn].filter(Boolean).join(', ')));
  const applicant = line(e([r.customer_name, p.customerNameEn && `(${p.customerNameEn})`].filter(Boolean).join(' ') || '-'), false)
    + line(e([r.customer_phone, p.kakaoId && `카톡 ${p.kakaoId}`].filter(Boolean).join(' · ')))
    + line(e(r.customer_email))
    + (p.pickupSameAsCustomer === false ? line(e(p.customerAddress)) : '')
    + line(p.entryDate && `한국 입국일 ${e(p.entryDate)}`);
  const people = `<section class="rd-group"><h4 class="rd-gtitle">주소</h4><div class="rd-columns">
    <div><h5 class="rd-sub">픽업지</h5>${pickup}</div>
    <div><h5 class="rd-sub">한국 배송지</h5>${destination}</div>
    <div><h5 class="rd-sub">신청인</h5>${applicant}</div>
  </div></section>`;
  const feeRows = [['기본 운임', t.base], ['규격 초과', t.oversize], ['중량 초과', t.overweight], ['캐리어', t.carrier], ['멀티 화물', t.multiBox], ['이삿짐 통관', t.movingCustoms], ['픽업비', p.methodFee]]
    .filter(([, v]) => v > 0)
    .map(([k, v]) => `<tr><td class="rd-muted">${k}</td><td class="rd-num">${euro(v)}</td></tr>`).join('');
  const fees = p.estimatedTotal != null
    ? `<section class="rd-group"><h4 class="rd-gtitle">요금</h4><table class="rd-fees">${feeRows}<tr class="rd-sum"><td>합계</td><td class="rd-num">${euro(p.estimatedTotal)}</td></tr></table></section>`
    : '';
  return `<div class="rd"><section class="rd-group"><h4 class="rd-gtitle">개요</h4>${summary}</section>${boxSection}${people}${fees}</div>`;
}

// ---- 진행상태 목록 (노션의 선택 속성처럼) ----
// 팝업을 화면 안에 둔다: 아래 공간이 모자라면 위로 열고, 높이는 남은 공간까지만 (넘치면 안에서 스크롤)
function custPlacePop(pop, anchor) {
  const rect = anchor.getBoundingClientRect();
  const below = window.innerHeight - rect.bottom - 8;
  const above = rect.top - 8;
  const up = below < 300 && above > below;
  pop.style.maxHeight = Math.min(440, up ? above : below) + 'px';
  pop.style.left = Math.max(window.scrollX + 4, Math.min(rect.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - pop.offsetWidth - 8)) + 'px';
  pop.style.top = (up ? rect.top + window.scrollY - 2 - pop.offsetHeight : rect.bottom + window.scrollY + 2) + 'px';
}

// anchor: 진행상태 칸(td) 또는 열 메뉴의 '상태 목록 편집'(이때는 고르지 않고 편집만)
function openStagePop(anchor, editOnly) {
  closeStagePop(true);
  cust.pop = editOnly ? '__edit' : anchor.dataset.id;
  cust.popEdit = null;
  cust.popQuery = '';
  const pop = document.createElement('div');
  pop.id = 'st-pop';
  pop.className = 'st-pop';
  document.body.append(pop);
  renderStagePop();
  custPlacePop(pop, anchor);
  setTimeout(() => document.addEventListener('mousedown', stagePopOutside), 0);
}
function stagePopOutside(e) {
  const pop = document.getElementById('st-pop');
  if (pop && !pop.contains(e.target)) closeStagePop();
}
function closeStagePop(silent) {
  const pop = document.getElementById('st-pop');
  if (pop) pop.remove();
  document.removeEventListener('mousedown', stagePopOutside);
  const had = cust.pop;
  cust.pop = null;
  cust.popEdit = null;
  if (had && !silent) {
    renderCustomersTab(true);
  }
}
function renderStagePop() {
  const pop = document.getElementById('st-pop');
  if (!pop) return;
  const listScroll = pop.querySelector('.st-list')?.scrollTop || 0; // 다시 그려도 목록 위치 유지
  const r = state.requests.find((x) => x.id === cust.pop);
  const q = cust.popQuery.trim();
  const ql = q.toLowerCase();
  const stages = custStages(cust.type);
  const current = stages.find((s) => r && s.id === r.stage_id);
  const exact = stages.some((s) => s.name.toLowerCase() === ql);
  const option = (s) => cust.popEdit === s.id
    ? `<div class="st-edit">
        <input class="cust-input" id="st-edit-name" value="${escapeHtml(s.name)}" onkeydown="if (event.key === 'Enter') saveStageName(${s.id}); if (event.key === 'Escape') { cust.popEdit = null; renderStagePop(); }">
        <div class="st-edit-groups">${Object.entries(CUST_GROUPS).map(([g, label]) => `<button class="st-chip st-${g}${s.grp === g ? ' is-on' : ''}" onclick="updateStageFromPop(${s.id}, { grp: '${g}' })">${label}</button>`).join('')}</div>
        <div class="st-edit-actions"><button class="st-del" onclick="deleteStage(${s.id})">삭제</button><button onclick="saveStageName(${s.id})">완료</button></div>
      </div>`
    : `<div class="st-opt${current && current.id === s.id ? ' is-current' : ''}"><button class="st-pick" onclick="pickStage(${s.id})">${stageChip(s)}</button><button class="st-more" title="이름·구분 변경, 삭제" onclick="cust.popEdit = ${s.id}; renderStagePop(); setTimeout(() => document.getElementById('st-edit-name')?.select(), 0)">⋯</button></div>`;
  pop.innerHTML = `
    <input class="cust-input st-search" placeholder="검색하거나 새 상태 입력" value="${escapeHtml(cust.popQuery)}">
    <div class="st-list">
      ${current ? `<div class="st-clear"><button onclick="pickStage(null)">상태 지우기</button></div>` : ''}
      ${Object.entries(CUST_GROUPS).map(([g, label]) => {
        const list = stages.filter((s) => s.grp === g && (!ql || s.name.toLowerCase().includes(ql)));
        return list.length || cust.popEdit ? `<div class="st-group">${label}</div>${list.map(option).join('')}` : '';
      }).join('')}
      ${q && !exact ? `<div class="st-create">만들기 <b>${escapeHtml(q)}</b>${Object.entries(CUST_GROUPS).map(([g, label]) => `<button class="st-chip st-${g}" onclick="createStage('${g}')">${label}에</button>`).join('')}</div>` : ''}
    </div>`;
  const search = pop.querySelector('.st-search');
  search.addEventListener('input', () => {
    cust.popQuery = search.value;
    renderStagePop();
    const s = document.querySelector('#st-pop .st-search');
    s.focus();
    s.setSelectionRange(s.value.length, s.value.length);
  });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeStagePop();
    if (e.key === 'Enter') {
      const first = stages.find((s) => s.name.toLowerCase().includes(cust.popQuery.trim().toLowerCase()));
      if (cust.popQuery.trim() && !exact) createStage('todo');
      else if (first) pickStage(first.id);
    }
  });
  pop.querySelector('.st-list').scrollTop = listScroll;
  if (!cust.popEdit) search.focus({ preventScroll: true });
}
async function pickStage(stageId) {
  if (cust.pop === '__edit') return; // 편집만 하는 목록
  const id = cust.pop;
  closeStagePop(true);
  const { error } = await sb.from('requests').update({ stage_id: stageId }).eq('id', id);
  if (error) uiAlert('상태 변경 오류: ' + error.message);
  await loadDataFromSupabase();
  renderCustomersTab(true);
}
async function createStage(grp) {
  const name = cust.popQuery.trim();
  if (!name) return;
  const same = custStages(cust.type).filter((s) => s.grp === grp);
  const sort = same.length ? Math.max(...same.map((s) => s.sort)) + 10 : 10;
  const { data, error } = await sb.from('request_stages').insert({ type: cust.type, grp, name, sort }).select().single();
  if (error) return uiAlert('추가 오류: ' + error.message);
  await loadCustomerMeta();
  if (cust.pop === '__edit') { cust.popQuery = ''; renderStagePop(); return; }
  await pickStage(data.id);
}
async function saveStageName(id) {
  const name = (document.getElementById('st-edit-name')?.value || '').trim();
  if (!name) return uiAlert('상태 이름을 비울 수 없습니다.');
  await updateStageFromPop(id, { name });
  cust.popEdit = null;
  renderStagePop();
}
async function updateStageFromPop(id, patch) {
  if (patch.grp) {
    // 구분을 바꾸면 그 구분의 맨 아래로
    const same = custStages(cust.type).filter((s) => s.grp === patch.grp && s.id !== id);
    patch.sort = same.length ? Math.max(...same.map((s) => s.sort)) + 10 : 10;
  }
  const { error } = await sb.from('request_stages').update(patch).eq('id', id);
  if (error) return uiAlert('저장 오류: ' + error.message);
  await loadCustomerMeta();
  cust.lastSig = '';
  renderStagePop();
}
async function deleteStage(id) {
  const s = cust.stages.find((x) => x.id === id);
  const used = state.requests.filter((r) => r.stage_id === id).length;
  const auto = { new: '신청이 들어올 때', angebot: '견적서를 발행할 때', excel: '통관 엑셀을 받을 때', cancel: '신청을 거절할 때' }[s.auto_key];
  const msg = [`'${s.name}' 상태를 목록에서 지웁니다.`, used ? `이 상태인 ${used}건은 상태가 비워집니다.` : '', auto ? `${auto} 자동으로 이 상태로 바뀌던 기능도 꺼집니다.` : ''].filter(Boolean).join('\n');
  const pop = document.getElementById('st-pop');
  if (pop) pop.style.visibility = 'hidden';
  const ok = await uiConfirm(msg, { title: '상태를 지울까요?', okText: '지우기', danger: true });
  if (pop) pop.style.visibility = '';
  if (!ok) return;
  const { error } = await sb.from('request_stages').delete().eq('id', id);
  if (error) return uiAlert('삭제 오류: ' + error.message);
  cust.popEdit = null;
  await Promise.all([loadCustomerMeta(), loadDataFromSupabase()]);
  cust.lastSig = '';
  renderStagePop();
}

// ---- 열: 폭 조절 · 메뉴(이름·정렬·필터·숨기기·삭제) · 추가 ----
// 머리줄 오른쪽 끝을 끌어 폭을 바꾼다. 놓으면 관리자 공유 설정으로 저장.
function custResizeStart(e) {
  const handle = e.target.closest('[data-resize]');
  if (!handle) return custHeadDragStart(e);
  e.preventDefault();
  const key = handle.dataset.resize;
  const colEl = document.querySelector(`#cust-sheet col[data-col="${key}"]`);
  const table = document.querySelector('#cust-sheet table');
  const startX = e.clientX;
  const startW = colEl.offsetWidth || parseInt(colEl.style.width, 10);
  const startTable = table.offsetWidth;
  cust.busy = true;
  document.body.classList.add('is-resizing');
  const move = (ev) => {
    const w = Math.max(50, startW + ev.clientX - startX);
    colEl.style.width = w + 'px';
    table.style.width = startTable + (w - startW) + 'px';
  };
  const up = async () => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    document.body.classList.remove('is-resizing');
    cust.busy = false;
    const conf = (cust.settings[cust.type] = cust.settings[cust.type] || {});
    conf.widths = { ...(conf.widths || {}), [key]: parseInt(colEl.style.width, 10) };
    await saveSheetSettings();
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
}

// 열 머리를 눌러 끌면 순서를 바꾼다 (5px 넘게 움직여야 끌기, 아니면 그냥 클릭 → 메뉴)
function custHeadDragStart(e) {
  const th = e.target.closest('th[data-col]');
  if (!th || e.button !== 0) return;
  const startX = e.clientX;
  let dragging = false;
  let target = null;
  let after = false;
  const ths = () => [...document.querySelectorAll('#cust-sheet th[data-col]')];
  const clear = () => ths().forEach((x) => x.classList.remove('drop-before', 'drop-after'));
  const move = (ev) => {
    if (!dragging && Math.abs(ev.clientX - startX) < 5) return;
    if (!dragging) {
      dragging = true;
      cust.busy = true;
      th.classList.add('is-dragging');
      document.body.classList.add('is-col-dragging');
    }
    clear();
    target = ths().find((x) => { const b = x.getBoundingClientRect(); return ev.clientX >= b.left && ev.clientX < b.right; }) || null;
    if (target && target !== th) {
      const b = target.getBoundingClientRect();
      after = ev.clientX > b.left + b.width / 2;
      target.classList.add(after ? 'drop-after' : 'drop-before');
    }
  };
  const up = async () => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    if (!dragging) return;
    cust.justDragged = true; // 끌기 뒤에 따라오는 click으로 메뉴가 열리지 않게
    setTimeout(() => (cust.justDragged = false), 0);
    clear();
    th.classList.remove('is-dragging');
    document.body.classList.remove('is-col-dragging');
    cust.busy = false;
    if (!target || target === th) return;
    const keys = custAllCols().map((c) => c.key).filter((k) => k !== th.dataset.col);
    keys.splice(keys.indexOf(target.dataset.col) + (after ? 1 : 0), 0, th.dataset.col);
    const conf = (cust.settings[cust.type] = cust.settings[cust.type] || {});
    conf.order = keys;
    renderCustomersTab(true);
    await saveSheetSettings();
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
}

function custPopAt(anchor, id) {
  closeColMenu(true);
  const pop = document.createElement('div');
  pop.id = id;
  pop.className = 'st-pop col-menu';
  document.body.append(pop);
  const rect = anchor.getBoundingClientRect();
  pop.style.left = Math.min(rect.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - 270) + 'px';
  pop.style.top = rect.bottom + window.scrollY + 2 + 'px';
  pop.style.maxHeight = Math.max(200, window.innerHeight - rect.bottom - 10) + 'px';
  setTimeout(() => document.addEventListener('mousedown', colMenuOutside), 0);
  return pop;
}
function colMenuOutside(e) {
  const pop = document.getElementById('col-menu');
  if (pop && !pop.contains(e.target)) closeColMenu();
}
function closeColMenu(silent) {
  const pop = document.getElementById('col-menu');
  if (pop) pop.remove();
  document.removeEventListener('mousedown', colMenuOutside);
  const had = cust.menu;
  cust.menu = null;
  if (had && !silent) renderCustomersTab(true);
}

function openColMenu(key) {
  if (cust.justDragged) return;
  closeStagePop(true);
  const th = document.querySelector(`#cust-sheet th[data-col="${key}"]`) || document.querySelector('.cust-toolbar');
  const col = custAllCols().find((c) => c.key === key);
  if (!col) return;
  const pop = custPopAt(th, 'col-menu');
  cust.menu = key;
  const view = custView();
  const sort = view.sort && view.sort.key === key ? view.sort.dir : 0;
  const f = (view.filters || {})[key];
  const fixed = key === '__case' || key === 'name';
  let filterHtml;
  if (key === '__stage') {
    const picked = Array.isArray(f) ? f : [];
    filterHtml = Object.entries(CUST_GROUPS).map(([g, label]) => {
      const list = custStages().filter((s) => s.grp === g);
      return list.length ? `<div class="st-group">${label}</div>${list.map((s) => `<label class="cm-check"><input type="checkbox" value="${s.id}" ${picked.includes(s.id) ? 'checked' : ''}> ${stageChip(s)}</label>`).join('')}` : '';
    }).join('') + `<label class="cm-check"><input type="checkbox" value="none" ${picked.includes('none') ? 'checked' : ''}> (빈 칸)</label>`;
  } else if (col.type === 'date') {
    const d = f && typeof f === 'object' ? f : {};
    filterHtml = `<div class="cm-dates"><input class="cust-input cm-from" type="date" value="${escapeHtml(d.from || '')}"><span>~</span><input class="cust-input cm-to" type="date" value="${escapeHtml(d.to || '')}"></div>`;
  } else {
    filterHtml = `<input class="cust-input cm-filter" placeholder="포함하는 글자 · (빈 칸)" value="${escapeHtml(typeof f === 'string' ? f : '')}">`;
  }
  pop.innerHTML = `
    <div class="cm-sec cm-head">
      <input class="cust-input cm-name" value="${escapeHtml(col.label)}" title="열 이름 (Enter로 저장)">
      <button class="cm-icon${sort > 0 ? ' is-on' : ''}" title="오름차순" onclick="setColSort(${jsArg(key)}, ${sort > 0 ? 'null' : 1})">${CUST_ICONS.up}</button>
      <button class="cm-icon${sort < 0 ? ' is-on' : ''}" title="내림차순" onclick="setColSort(${jsArg(key)}, ${sort < 0 ? 'null' : -1})">${CUST_ICONS.down}</button>
      ${fixed ? '' : `<button class="cm-icon" title="열 숨기기" onclick="hideColumn(${jsArg(key)})">${CUST_ICONS.eyeOff}</button>`}
      ${col.custom ? `<button class="cm-icon cm-danger" title="열 삭제" onclick="deleteCustomColumn(${jsArg(key)})">${CUST_ICONS.trash}</button>` : ''}
    </div>
    ${col.readonly ? '' : `<div class="cm-sec"><div class="cm-label">필터</div>${filterHtml}</div>`}
    ${key === '__stage' ? `<div class="cm-sec"><button onclick="openStageEditor()">상태 목록 편집</button></div>` : ''}`;
  const dates = [pop.querySelector('.cm-from'), pop.querySelector('.cm-to')];
  if (dates[0]) dates.forEach((el) => el.addEventListener('change', () => setColFilter(key, { from: dates[0].value, to: dates[1].value }, true)));
  const name = pop.querySelector('.cm-name');
  name.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') renameColumn(key, name.value);
    if (e.key === 'Escape') closeColMenu();
  });
  name.addEventListener('blur', () => { if (name.value.trim() && name.value.trim() !== col.label) renameColumn(key, name.value, true); });
  const text = pop.querySelector('.cm-filter');
  if (text) {
    text.addEventListener('input', () => setColFilter(key, text.value, true));
    text.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') closeColMenu(); });
    text.focus();
  }
  pop.querySelectorAll('.cm-check input').forEach((box) => box.addEventListener('change', () => {
    const vals = [...pop.querySelectorAll('.cm-check input:checked')].map((b) => (b.value === 'none' ? 'none' : Number(b.value)));
    setColFilter(key, vals, true);
  }));
}

// dir가 null이면 정렬 해제 (같은 화살표를 한 번 더 누를 때)
function openStageEditor() {
  const th = document.querySelector('#cust-sheet th[data-col="__stage"]');
  closeColMenu(true);
  openStagePop(th, true);
}
function setColSort(key, dir) {
  const view = custView();
  view.sort = key && dir ? { key, dir } : null;
  saveCustView();
  closeColMenu(true);
  renderCustomersTab(true);
}
// keepOpen: 메뉴를 연 채로 표만 다시 그린다 (입력하면서 결과를 바로 보기)
function setColFilter(key, value, keepOpen) {
  const view = custView();
  view.filters = view.filters || {};
  if (custFilterEmpty(value)) delete view.filters[key];
  else view.filters[key] = value;
  saveCustView();
  if (keepOpen) {
    const menu = cust.menu;
    cust.menu = null;
    renderCustomersTab(true);
    cust.menu = menu;
    return;
  }
  closeColMenu(true);
  renderCustomersTab(true);
}
async function renameColumn(key, value, keepOpen) {
  const label = String(value || '').trim();
  if (!label) return;
  const conf = (cust.settings[cust.type] = cust.settings[cust.type] || {});
  const custom = (conf.columns || []).find((c) => c.key === key);
  if (custom) custom.label = label;
  else conf.labels = { ...(conf.labels || {}), [key]: label };
  await saveSheetSettings();
  if (!keepOpen) closeColMenu();
}
async function hideColumn(key) {
  const conf = (cust.settings[cust.type] = cust.settings[cust.type] || {});
  conf.hidden = [...new Set([...(conf.hidden || []), key])];
  await saveSheetSettings();
  closeColMenu();
}
function openHiddenMenu(btn) {
  const conf = cust.settings[cust.type] || {};
  const hidden = custAllCols().filter((c) => (conf.hidden || []).includes(c.key));
  const pop = custPopAt(btn, 'col-menu');
  cust.menu = '__hidden';
  pop.innerHTML = `<div class="cm-sec"><div class="cm-label">숨긴 열 (눌러서 다시 보이기)</div>${hidden.map((c) => `<button class="cm-item" onclick="showColumn(${jsArg(c.key)})">${escapeHtml(c.label)}</button>`).join('')}</div>`;
}
async function showColumn(key) {
  const conf = cust.settings[cust.type] || {};
  conf.hidden = (conf.hidden || []).filter((k) => k !== key);
  await saveSheetSettings();
  closeColMenu();
}
async function addCustomColumn() {
  const th = document.querySelector('#cust-sheet th.c-add');
  const pop = custPopAt(th, 'col-menu');
  cust.menu = '__add';
  cust.newKind = 'text';
  pop.innerHTML = `<div class="cm-sec"><div class="cm-label">새 열 (맨 오른쪽에 추가)</div>
      <div class="cm-head"><input class="cust-input cm-new" placeholder="열 이름"><button class="cm-icon cm-ok" title="추가" onclick="createCustomColumn()">${CUST_ICONS.plus}</button></div>
      <div class="cm-kind"><button class="is-on" data-kind="text">글자</button><button data-kind="date">날짜</button></div></div>`;
  pop.querySelectorAll('.cm-kind button').forEach((b) => b.addEventListener('click', () => {
    cust.newKind = b.dataset.kind;
    pop.querySelectorAll('.cm-kind button').forEach((x) => x.classList.toggle('is-on', x === b));
  }));
  const input = pop.querySelector('.cm-new');
  input.focus();
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') createCustomColumn(); if (e.key === 'Escape') closeColMenu(); });
}
async function createCustomColumn(kind = cust.newKind || 'text') {
  const label = (document.querySelector('#col-menu .cm-new')?.value || '').trim();
  if (!label) return uiAlert('열 이름을 적어 주세요.');
  const conf = (cust.settings[cust.type] = cust.settings[cust.type] || {});
  const key = 'c_' + Date.now().toString(36);
  conf.columns = [...(conf.columns || []), { key, label, kind }];
  if (conf.order) conf.order = [...conf.order.filter((k) => k !== key), key]; // 순서를 바꾼 적이 있어도 맨 오른쪽
  await saveSheetSettings();
  closeColMenu();
}
async function deleteCustomColumn(key) {
  const conf = cust.settings[cust.type] || {};
  const col = (conf.columns || []).find((c) => c.key === key);
  const pop = document.getElementById('col-menu');
  if (pop) pop.style.visibility = 'hidden';
  const ok = await uiConfirm(`'${col ? col.label : ''}' 열을 지웁니다. 이 열에 적은 값은 화면에서 사라집니다.`, { title: '열을 지울까요?', okText: '지우기', danger: true });
  if (pop) pop.style.visibility = '';
  if (!ok) return;
  conf.columns = (conf.columns || []).filter((c) => c.key !== key);
  conf.hidden = (conf.hidden || []).filter((k) => k !== key);
  if (conf.widths) delete conf.widths[key];
  const view = custView();
  if (view.filters) delete view.filters[key];
  if (view.sort && view.sort.key === key) view.sort = null;
  saveCustView();
  await saveSheetSettings();
  closeColMenu();
}

// 통관품목 편집 창에서 쓰는 팝업
function custModal(title, body, footer) {
  let el = document.getElementById('cust-modal');
  if (!el) {
    el = document.createElement('div');
    el.id = 'cust-modal';
    el.className = 'modal-overlay';
    document.body.append(el);
  }
  el.innerHTML = `<div class="modal-dialog cust-dialog"><div class="modal-header"><div class="card-title">${title}</div><button class="btn btn-secondary btn-sm" onclick="closeCustModal()">닫기</button></div><div class="modal-body">${body}</div>${footer ? `<div class="modal-footer">${footer}</div>` : ''}</div>`;
  el.classList.remove('hidden');
}
function closeCustModal() {
  const el = document.getElementById('cust-modal');
  if (el) el.classList.add('hidden');
}

/* ---- 엑셀 내보내기 · 견적서 발행 (스케줄 페이지에서 옮겨 옴) ---- */
let excelJsLoading = null;
function loadExcelJs() {
  if (window.ExcelJS) return Promise.resolve();
  excelJsLoading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'vendor/exceljs.min.js';
    script.onload = resolve;
    script.onerror = () => { excelJsLoading = null; reject(new Error('엑셀 모듈을 불러오지 못했습니다.')); };
    document.head.append(script);
  });
  return excelJsLoading;
}
async function exportRequestXlsx(id) {
  const r = state.requests.find(x => x.id === id);
  if (!r) return;
  let rows;
  const keywords = await custCustomsKeywords();
  try {
    rows = window.DokgodaliExport.toRows(r, { keywords });
  } catch (error) {
    return uiAlert(error.message === 'delivery_undecided' ? '배송지가 미정인 요청이라 내보낼 수 없습니다. 고객에게 배송지를 받은 뒤 내보내 주세요.' : '엑셀 변환 오류: ' + error.message);
  }
  if (!rows.length) return uiAlert('내보낼 물품이 없습니다.');
  // 통관품목 번호(O열)를 못 찾은 물품이 있으면 알려 준다
  const missing = rows.filter((row) => !row[14]).map((row) => row[17]);
  if (missing.length && !(await uiConfirm(`통관품목 번호를 찾지 못한 물품이 있습니다:\n${missing.join(', ')}\n\n이 칸은 비워서 내보냅니다. 통관 번호 관리 탭에서 키워드를 추가하면 다음부터 채워집니다.`, { title: '통관품목 번호가 빈 물품', okText: '그대로 내보내기' }))) return;
  let buffer;
  try {
    await loadExcelJs();
    const res = await fetch('templates/bulk-upload-template.xlsx', { cache: 'no-cache' });
    if (!res.ok) throw new Error('엑셀 양식 파일을 불러오지 못했습니다.');
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await res.arrayBuffer());
    window.DokgodaliExport.fillTemplate(book.getWorksheet('신청'), rows);
    buffer = await book.xlsx.writeBuffer();
  } catch (error) {
    return uiAlert(error.message);
  }
  const p = r.payload || {};
  const d = new Date();
  const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const name = String(p.recipientNameKo || r.customer_name || r.id).replace(/[\\/:*?"<>|]/g, '');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  link.download = `대량등록_${name}_${ymd}.xlsx`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  // 진행 상태를 '엑셀 업로드'로 (이미 더 뒤 단계면 그대로)
  const { error: stageError } = await sb.rpc('advance_request_stage', { p_id: id, p_auto_key: 'excel' });
  if (stageError) console.warn('진행 상태 변경 실패:', stageError.message);
  else { await loadDataFromSupabase(); renderCustomersTab(true); }
}
// ---------- 배송 견적서(Angebot) 발행 (dokgodali-angebot.js)
// 편집 창에서 항목·금액·문구를 고친 뒤 발행하면: 번호를 받고(assign_angebot_numbers) →
// 내용을 requests.angebot에 저장(고객 수정 잠김) → PDF를 내려받는다.
// 회사 주소·은행 정보는 공개 코드에 두지 않고 company_settings(관리자만 읽기)에서 읽는다.
let angebotDraft = null; // { id, data, settings }
let angebotAssets = null;
function loadAngebotAssets() {
  angebotAssets ??= (async () => {
    if (!window.DokgodaliAngebotFonts) {
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'fonts/roboto-condensed.js';
        script.onload = resolve;
        script.onerror = () => reject(new Error('견적서 글꼴을 불러오지 못했습니다.'));
        document.head.append(script);
      });
    }
    const res = await fetch('images/logo-angebot.png');
    if (!res.ok) throw new Error('견적서 로고를 불러오지 못했습니다.');
    const logo = { data: new Uint8Array(await res.arrayBuffer()), w: 100, h: 100 * 447 / 744 };
    return { fonts: window.DokgodaliAngebotFonts, logo };
  })().catch(error => { angebotAssets = null; throw error; });
  return angebotAssets;
}
async function loadCompanySettings() {
  const { data, error } = await sb.from('company_settings').select('data').eq('id', 1).maybeSingle();
  if (error) throw new Error('회사 설정을 불러오지 못했습니다: ' + error.message);
  return (data && data.data) || {};
}
async function renderAngebotPdf(data, settings) {
  const { fonts, logo } = await loadAngebotAssets();
  return window.DokgodaliAngebot.render(jspdf.jsPDF, data, settings, logo, fonts);
}
function angebotFileName(data, r) {
  const name = String((r && r.payload && r.payload.customerNameEn) || (r && r.customer_name) || '').replace(/[\\/:*?"<>|\s]+/g, '_');
  return `Angebot_${data.number || 'Entwurf'}${name ? '_' + name : ''}.pdf`;
}
async function openAngebotEditor(id) {
  const r = state.requests.find(x => x.id === id);
  if (!r) return;
  let settings;
  try {
    settings = await loadCompanySettings();
  } catch (error) {
    return uiAlert(error.message);
  }
  if (!settings.companyName || !Array.isArray(settings.footer)) {
    return uiAlert('견적서 아래쪽에 들어갈 회사 주소·연락처·은행 정보가 아직 없습니다. 관리자 설정에서 먼저 넣어 주세요.', { title: '회사 정보가 필요합니다' });
  }
  // 발행을 취소했다가 다시 여는 경우엔 저장해 둔 내용을, 처음이면 신청서에서 만든 내용을 쓴다.
  const data = r.angebot
    ? JSON.parse(JSON.stringify(r.angebot))
    : window.DokgodaliAngebot.fromDeliveryRequest(r, settings, { number: r.angebot_no || '', customerNo: r.case_no || '' });
  delete data.settings;
  angebotDraft = { id, data, settings };
  document.getElementById('angebot-modal-title').textContent = r.angebot_no ? `견적서 발행 · ${r.angebot_no}` : '견적서 발행';
  renderAngebotEditor();
  document.getElementById('angebot-modal').classList.remove('hidden');
}
function closeAngebotModal() {
  document.getElementById('angebot-modal').classList.add('hidden');
  angebotDraft = null;
}
function renderAngebotEditor() {
  const d = angebotDraft.data;
  const e = escapeHtml;
  const items = d.items.map((it, i) => `
    <div class="ab-item">
      <span class="ab-pos">${i + 1}.</span>
      <div class="ab-item-main">
        <input class="form-control ab-item-title" value="${e(it.title)}" oninput="angebotItem(${i}, 'title', this.value)" aria-label="항목 ${i + 1} 이름">
        <textarea class="form-control" rows="2" oninput="angebotItem(${i}, 'text', this.value)" aria-label="항목 ${i + 1} 설명">${e(it.text || '')}</textarea>
      </div>
      <label class="ab-num"><span>수량</span><input class="form-control" type="number" min="0" step="1" value="${e(it.qty)}" oninput="angebotItem(${i}, 'qty', this.value)"></label>
      <label class="ab-num"><span>단가 (€)</span><input class="form-control" type="number" min="0" step="0.01" value="${e(it.unitPrice)}" oninput="angebotItem(${i}, 'unitPrice', this.value)"></label>
      <button class="btn btn-secondary btn-sm ab-remove" onclick="angebotRemoveItem(${i})" aria-label="항목 ${i + 1} 삭제">삭제</button>
    </div>`).join('');
  document.getElementById('angebot-body').innerHTML = `
    <p class="ab-hint">PDF는 독일어로 나옵니다. 신청서 내용으로 미리 채웠으니 확인하고 고쳐 주세요.</p>
    <div class="ab-section">
      <div class="ab-title">받는 사람</div>
      <textarea class="form-control" rows="4" oninput="angebotDraft.data.recipient = this.value.split('\\n').filter(Boolean)">${e(d.recipient.join('\n'))}</textarea>
    </div>
    <div class="ab-section">
      <div class="ab-title">견적 정보</div>
      ${d.facts.map(([label, value], i) => `<label class="ab-fact"><span>${e(label.replace(/:$/, ''))}</span><input class="form-control" value="${e(value)}" oninput="angebotDraft.data.facts[${i}][1] = this.value"></label>`).join('')}
    </div>
    <div class="ab-section">
      <div class="ab-title">항목 <span class="ab-note">금액은 부가세 포함</span></div>
      ${items}
      <button class="btn btn-secondary btn-sm" onclick="angebotAddItem()">+ 항목 추가</button>
      <label class="ab-fact ab-vat"><span>부가세율 (%)</span><input class="form-control" type="number" min="0" step="0.1" value="${e(Math.round((Number(d.vatRate) || 0) * 1000) / 10)}" oninput="angebotDraft.data.vatRate = (Number(this.value) || 0) / 100; updateAngebotSum()"></label>
    </div>
    <div class="ab-section">
      <div class="ab-title">Vereinbarung <span class="ab-note">한 줄에 한 항목 · {Nr} = 견적서 번호, {Betrag} = 총액</span></div>
      <textarea class="form-control" rows="9" oninput="angebotDraft.data.terms = this.value.split('\\n').filter(Boolean)">${e(d.terms.join('\n'))}</textarea>
    </div>
    <div class="ab-section">
      <div class="ab-title">Bezahlung</div>
      <textarea class="form-control" rows="2" oninput="angebotDraft.data.payment = this.value.split('\\n').filter(Boolean)">${e(d.payment.join('\n'))}</textarea>
    </div>`;
  updateAngebotSum();
}
function angebotItem(i, key, value) {
  angebotDraft.data.items[i][key] = key === 'qty' || key === 'unitPrice' ? Number(value) || 0 : value;
  updateAngebotSum();
}
function angebotAddItem() {
  angebotDraft.data.items.push({ title: '', text: '', qty: 1, unitPrice: 0 });
  renderAngebotEditor();
}
function angebotRemoveItem(i) {
  angebotDraft.data.items.splice(i, 1);
  renderAngebotEditor();
}
function updateAngebotSum() {
  const t = window.DokgodaliAngebot.totals(angebotDraft.data.items, Number(angebotDraft.data.vatRate) || 0);
  const eur = n => '€' + n.toFixed(2).replace('.', ',');
  document.getElementById('angebot-sum').innerHTML = `합계 <b>${eur(t.gross)}</b> <span>netto ${eur(t.net)} · USt ${eur(t.vat)}</span>`;
}
async function previewAngebot() {
  const d = angebotDraft;
  if (!d) return;
  const preview = window.open('', '_blank'); // 클릭 직후 열어야 팝업 차단에 안 걸린다
  try {
    const doc = await renderAngebotPdf({ ...d.data, number: d.data.number || 'Entwurf', date: new Date().toISOString() }, d.settings);
    const url = doc.output('bloburl');
    if (preview) preview.location.href = url; else doc.save('Angebot_Entwurf.pdf');
  } catch (error) {
    if (preview) preview.close();
    uiAlert('미리보기 오류: ' + error.message);
  }
}
async function issueAngebot() {
  const d = angebotDraft;
  if (!d) return;
  const r = state.requests.find(x => x.id === d.id);
  if (!d.data.items.length) return uiAlert('항목이 하나 이상 있어야 합니다.');
  const ok = await uiConfirm(
    `${r && r.angebot_no ? `${r.angebot_no} 번호로 다시 발행합니다.` : '새 견적서 번호를 받아 발행합니다.'}\n발행하면 고객은 수정 링크로 신청 내용을 고칠 수 없습니다.`,
    { title: '견적서를 발행할까요?', okText: '발행' });
  if (!ok) return;
  const btn = document.getElementById('angebot-issue-btn');
  btn.disabled = true;
  try {
    const { data: nums, error } = await sb.rpc('assign_angebot_numbers', { p_id: d.id });
    if (error) throw new Error(error.message);
    const data = { ...d.data, number: nums.angebot_no, customerNo: nums.customer_no, date: new Date().toISOString() };
    const doc = await renderAngebotPdf(data, d.settings);
    // 나중에 같은 PDF를 다시 받을 수 있게 그때의 회사 정보도 함께 저장한다.
    const { error: saveError } = await sb.from('requests')
      .update({ angebot: { ...data, settings: d.settings }, quote_issued_at: new Date().toISOString() })
      .eq('id', d.id);
    if (saveError) throw new Error(saveError.message);
    doc.save(angebotFileName(data, r));
    closeAngebotModal();
    await loadDataFromSupabase();
    renderCustomersTab(true);
    openCustomerDetail(d.id);
    showToast(`견적서 ${data.number}를 발행했습니다.`);
  } catch (error) {
    uiAlert('견적서 발행 오류: ' + error.message);
  } finally {
    btn.disabled = false;
  }
}
async function downloadAngebot(id) {
  const r = state.requests.find(x => x.id === id);
  if (!r || !r.angebot) return;
  try {
    const settings = r.angebot.settings || await loadCompanySettings();
    const doc = await renderAngebotPdf(r.angebot, settings);
    doc.save(angebotFileName(r.angebot, r));
  } catch (error) {
    uiAlert('견적서 PDF 오류: ' + error.message);
  }
}


/* ================================================================
   통관 번호 관리: 통관품목(customs_items)과 키워드(customs_keywords)
   ================================================================ */
const customs = { items: [], keywords: [], search: '', loaded: false };

async function loadCustoms() {
  const [items, keywords] = await Promise.all([
    sb.from('customs_items').select('*').order('code'),
    sb.from('customs_keywords').select('*').order('keyword'),
  ]);
  if (items.error) throw new Error(items.error.message);
  customs.items = items.data || [];
  customs.keywords = keywords.data || [];
  customs.loaded = true;
}

async function renderCustomsTab(force) {
  const root = document.getElementById('admin-customs-section');
  if (!customs.loaded) {
    root.innerHTML = '<div class="cust-empty">불러오는 중…</div>';
    try {
      await loadCustoms();
    } catch (error) {
      root.innerHTML = `<div class="cust-empty">통관품목을 불러오지 못했습니다: ${escapeHtml(error.message)}</div>`;
      return;
    }
    force = true;
  }
  if (!force) return; // 4초마다 다시 그리지 않는다 (입력 중 방해 방지)
  const q = customs.search.trim().toLowerCase();
  const kwByCode = {};
  customs.keywords.forEach((k) => (kwByCode[k.code] = kwByCode[k.code] || []).push(k));
  const items = customs.items.filter((it) => !q || String(it.code).includes(q) || it.name.toLowerCase().includes(q) || (kwByCode[it.code] || []).some((k) => k.keyword.includes(q)));
  root.innerHTML = `
    <div class="cust-toolbar">
      <input class="cust-input cust-search customs-search" type="search" placeholder="번호·품목명·키워드 검색 (예: 445, 컴퓨터, mac mini)" value="${escapeHtml(customs.search)}" oncompositionend="this.dispatchEvent(new Event('input'))" oninput="if (event.isComposing) return; customs.search = this.value; renderCustomsTab(true); const el = document.querySelector('.customs-search'); el.focus(); el.setSelectionRange(el.value.length, el.value.length);">
      <div class="cust-actions"><button class="btn btn-secondary btn-sm" onclick="openCustomsItemEditor()">+ 통관품목 추가</button></div>
    </div>
    <p class="cust-help">영문 품명에 키워드가 단어 그대로 들어 있으면 그 번호를 제안합니다. 키워드는 소문자 단수형으로 적어 주세요 (예: t-shirt, mac mini).</p>
    <div class="cust-sheet">
      <table class="sheet customs-table">
        <thead><tr><th>번호</th><th>통관품목명</th><th>HS</th><th>키워드</th></tr></thead>
        <tbody>${items.map((it) => `<tr class="${it.active ? '' : 'is-hidden'}">
          <td class="cust-no">${it.code}</td>
          <td><button class="link-btn" onclick="openCustomsItemEditor(${it.code})">${escapeHtml(it.name)}</button></td>
          <td>${escapeHtml(it.hs_code || '')}</td>
          <td><div class="kw-list">${(kwByCode[it.code] || []).map((k) => `<span class="kw-chip" title="${escapeHtml(k.note || '')}">${escapeHtml(k.keyword)}<button aria-label="${escapeHtml(k.keyword)} 삭제" onclick="deleteKeyword(${k.id}, ${jsArg(k.keyword)})">×</button></span>`).join('')}
            <button class="kw-add" title="키워드 추가" onclick="showKeywordInput(this, ${it.code})">+</button></div></td>
        </tr>`).join('') || '<tr><td colspan="4" class="cust-empty">검색 결과가 없습니다.</td></tr>'}</tbody>
      </table>
    </div>`;
}

// '+'를 누르면 그 자리에 입력칸 (Enter 추가, Esc·바깥 클릭 취소)
function showKeywordInput(btn, code) {
  const input = document.createElement('input');
  input.className = 'cust-input kw-input';
  input.placeholder = '예: t-shirt';
  btn.replaceWith(input);
  input.focus();
  const restore = () => { if (input.isConnected) input.replaceWith(btn); };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addKeyword(code, input.value);
    if (e.key === 'Escape') restore();
  });
  input.addEventListener('blur', () => setTimeout(() => { if (!input.value.trim()) restore(); }, 100));
}
async function addKeyword(code, value) {
  const keyword = value.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!keyword) return;
  const { error } = await sb.from('customs_keywords').insert({ keyword, code });
  if (error) {
    const dup = customs.keywords.find((k) => k.keyword === keyword);
    return uiAlert(error.code === '23505' && dup ? `'${keyword}'는 이미 ${dup.code}번에 등록돼 있습니다.` : '추가 오류: ' + error.message);
  }
  await loadCustoms();
  renderCustomsTab(true);
  const btn = [...document.querySelectorAll('.customs-table tr')].find((tr) => tr.querySelector('.cust-no')?.textContent === String(code))?.querySelector('.kw-add');
  if (btn) showKeywordInput(btn, code); // 이어서 더 넣을 수 있게
}
async function deleteKeyword(id, keyword) {
  if (!(await uiConfirm(`'${keyword}' 키워드를 지웁니다.`, { title: '키워드를 지울까요?', okText: '지우기', danger: true }))) return;
  const { error } = await sb.from('customs_keywords').delete().eq('id', id);
  if (error) return uiAlert('삭제 오류: ' + error.message);
  await loadCustoms();
  renderCustomsTab(true);
}

function openCustomsItemEditor(code) {
  const it = code != null ? customs.items.find((x) => x.code === code) : null;
  custModal(it ? `통관품목 ${it.code}` : '통관품목 추가',
    `<label class="ci-field"><span>번호</span><input class="form-control" data-ci="code" type="number" placeholder="운송사 통관품목 목록의 번호 (예: 445)" value="${it ? it.code : ''}" ${it ? 'disabled' : ''}></label>
     <label class="ci-field"><span>통관품목명</span><input class="form-control" data-ci="name" placeholder="대분류> 품목 (예: 디지털/공구> 컴퓨터)" value="${escapeHtml(it ? it.name : '')}"></label>
     <label class="ci-field"><span>HS 코드 앞자리</span><input class="form-control" data-ci="hs_code" placeholder="숫자 4~6자리 (예: 8471), 모르면 비워 두기" value="${escapeHtml(it ? it.hs_code || '' : '')}"></label>
     ${it ? `<label class="cust-radio"><input type="checkbox" data-ci="active" ${it.active ? 'checked' : ''}> 사용 중 (운송사 목록에서 빠지면 끄기)</label>` : ''}`,
    `<button class="btn btn-primary btn-sm" onclick="saveCustomsItem(${it ? it.code : 'null'})">저장</button>`);
}
async function saveCustomsItem(code) {
  const val = (k) => document.querySelector(`#cust-modal [data-ci="${k}"]`);
  const row = { name: val('name').value.trim(), hs_code: val('hs_code').value.trim() || null };
  if (!row.name) return uiAlert('통관품목명을 적어 주세요.');
  let error;
  if (code != null) {
    row.active = val('active').checked;
    ({ error } = await sb.from('customs_items').update(row).eq('code', code));
  } else {
    row.code = Number(val('code').value);
    if (!(Number.isInteger(row.code) && row.code > 0)) return uiAlert('번호를 적어 주세요.');
    ({ error } = await sb.from('customs_items').insert(row));
  }
  if (error) return uiAlert('저장 오류: ' + (error.code === '23505' ? '이미 있는 번호입니다.' : error.message));
  await loadCustoms();
  document.getElementById('cust-modal').classList.add('hidden');
  renderCustomsTab(true);
  showToast('저장했습니다.');
}
