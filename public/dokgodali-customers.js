/* 관리자 화면: 고객 관리 · 통관 번호 관리 탭 (dokgodali-schedule.html 전용).
   DB: sql/customers.sql (고객 번호·진행 상태), sql/customs.sql (통관품목·키워드).
   schedule.html의 sb, state, escapeHtml, jsArg, uiAlert, uiConfirm, showToast, loadDataFromSupabase, renderApp을 쓴다.

   고객 관리 표의 값은 신청서(payload)에서 자동으로 읽고, 관리자가 고친 값은 requests.admin_fields에 따로 저장한다
   (신청서 원본은 그대로 두고 표에서는 관리자 값이 우선). */

const CUST_GROUPS = { todo: 'To-do', in_progress: 'In progress', complete: 'Complete' };
const CUST_AUTO_KEYS = { '': '자동 전환 없음', new: '신청 접수 시', angebot: '견적서 발행 시', excel: '통관 엑셀 받을 때', cancel: '신청 거절 시' };

// 표의 칸: key = admin_fields 키, auto = 신청서에서 읽는 값
const CUST_COLUMNS = {
  delivery: [
    { key: 'name', label: '이름', auto: (r, p) => p.customerNameEn || p.customerName || r.customer_name },
    { key: 'pickupDate', label: '픽업일', type: 'date', auto: (r, p) => p.scheduleDate },
    { key: 'returnDate', label: '귀국일/ 이사짐통관서류 요청', type: 'date', auto: (r, p) => p.entryDate },
    { key: 'ffmDate', label: '프푸 배송일', type: 'date' },
    { key: 'note', label: '비고' },
  ],
  moving: [
    { key: 'name', label: '이름', auto: (r, p) => r.customer_name },
    { key: 'moveDate', label: '이사날짜', type: 'date', auto: (r, p) => p.movingDate },
    { key: 'phone', label: '연락처', auto: (r) => r.customer_phone },
    { key: 'email', label: '이메일', auto: (r) => r.customer_email },
    { key: 'address', label: '거주등록주소', auto: (r, p) => p.originAddress },
    { key: 'source', label: '연락한 경로' },
    { key: 'angebotNo', label: '견적서', auto: (r) => r.angebot_no },
    { key: 'receiptNo', label: '영수증' },
    { key: 'total', label: '총금액', auto: (r, p) => (p.total != null ? `€${Number(p.total).toFixed(2)}` : '') },
    { key: 'destination', label: '도착지', auto: (r, p) => (p.destTBD ? '' : p.destAddress) },
  ],
};
// 표에는 없지만 편집 창에서 고칠 수 있는 칸 (배송)
const CUST_EXTRA = {
  delivery: [
    { key: 'phone', label: '연락처', auto: (r) => r.customer_phone },
    { key: 'email', label: '이메일', auto: (r) => r.customer_email },
  ],
  moving: [{ key: 'note', label: '비고' }],
};

const cust = {
  type: 'delivery',
  search: '',
  stageFilter: '',
  stages: [],
  counters: [],
  loaded: false,
  lastSig: '',
  editingId: null,
};

const custPayload = (r) => r.payload || {};
const custFields = (type) => [...CUST_COLUMNS[type], ...CUST_EXTRA[type]];
function custValue(r, col) {
  const admin = r.admin_fields || {};
  if (admin[col.key] != null && admin[col.key] !== '') return String(admin[col.key]);
  return col.auto ? String(col.auto(r, custPayload(r)) ?? '') : '';
}
const custEmail = (r) => custValue(r, { key: 'email', auto: (x) => x.customer_email }).trim().toLowerCase();
const custStages = (type) => cust.stages.filter((s) => s.type === type).sort((a, b) => Object.keys(CUST_GROUPS).indexOf(a.grp) - Object.keys(CUST_GROUPS).indexOf(b.grp) || a.sort - b.sort);
const custNum = (r) => (r.case_start != null ? r.case_start : parseInt(String(r.case_no || '').replace(/\D/g, ''), 10) || 0);
const custDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v.replace(/^(\d{4})-0?(\d+)-0?(\d+)$/, '$1년 $2월 $3일') : v);

async function loadCustomerMeta() {
  const [stages, counters] = await Promise.all([
    sb.from('request_stages').select('*'),
    sb.from('case_counters').select('*'),
  ]);
  if (stages.error) throw new Error(stages.error.message);
  cust.stages = stages.data || [];
  cust.counters = counters.data || [];
  cust.loaded = true;
}

// 4초마다 다시 그리는데, 입력 중이거나 데이터가 그대로면 건너뛴다.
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
  }
  const sig = JSON.stringify([cust.type, cust.search, cust.stageFilter, cust.stages, state.requests.map((r) => [r.id, r.case_no, r.stage_id, r.admin_fields, r.payload, r.angebot_no, r.status])]);
  if (!force && sig === cust.lastSig) return;
  if (!force && root.contains(document.activeElement) && document.activeElement.matches('input, select, textarea')) return;
  cust.lastSig = sig;

  const type = cust.type;
  const stages = custStages(type);
  const stageById = Object.fromEntries(cust.stages.map((s) => [s.id, s]));
  const q = cust.search.trim().toLowerCase();
  const rows = state.requests
    .filter((r) => r.type === type)
    .filter((r) => {
      if (!cust.stageFilter) return true;
      const s = stageById[r.stage_id];
      return cust.stageFilter.startsWith('grp:') ? s && s.grp === cust.stageFilter.slice(4) : String(r.stage_id) === cust.stageFilter;
    })
    .filter((r) => !q || [r.case_no, ...custFields(type).map((c) => custValue(r, c))].some((v) => String(v || '').toLowerCase().includes(q)))
    .sort((a, b) => custNum(b) - custNum(a) || String(b.created_at).localeCompare(String(a.created_at)));

  // 같은 이메일의 다른 건 (배송 ↔ 이사 포함)
  const byEmail = {};
  state.requests.forEach((r) => {
    const e = custEmail(r);
    if (e) (byEmail[e] = byEmail[e] || []).push(r);
  });
  const linked = (r) => (byEmail[custEmail(r)] || []).filter((x) => x.id !== r.id)
    .map((x) => `<span class="cust-link">${x.type === 'moving' ? '이사' : '배송'} ${escapeHtml(x.case_no || '번호 없음')}</span>`).join('');

  const stageOptions = (current) => Object.entries(CUST_GROUPS).map(([grp, label]) => {
    const list = stages.filter((s) => s.grp === grp && (s.active || s.id === current));
    return list.length ? `<optgroup label="${label}">${list.map((s) => `<option value="${s.id}" ${s.id === current ? 'selected' : ''}>${escapeHtml(s.name)}</option>`).join('')}</optgroup>` : '';
  }).join('');
  const filterOptions = `<option value="">전체 상태</option>` + Object.entries(CUST_GROUPS).map(([grp, label]) =>
    `<option value="grp:${grp}" ${cust.stageFilter === `grp:${grp}` ? 'selected' : ''}>${label} 전체</option>` +
    stages.filter((s) => s.grp === grp && s.active).map((s) => `<option value="${s.id}" ${cust.stageFilter === String(s.id) ? 'selected' : ''}>　${escapeHtml(s.name)}</option>`).join('')).join('');

  const cols = CUST_COLUMNS[type];
  const counter = cust.counters.find((c) => c.type === type);
  root.innerHTML = `
    <div class="cust-toolbar">
      <div class="cust-seg">
        <button class="${type === 'delivery' ? 'active' : ''}" onclick="setCustomerType('delivery')">한국배송</button>
        <button class="${type === 'moving' ? 'active' : ''}" onclick="setCustomerType('moving')">이사</button>
      </div>
      <input class="form-control cust-search" type="search" placeholder="번호·이름·이메일 검색" value="${escapeHtml(cust.search)}" oninput="cust.search = this.value; renderCustomersTab(true); const el = document.querySelector('.cust-search'); el.focus(); el.setSelectionRange(el.value.length, el.value.length);">
      <select class="form-control cust-filter" onchange="cust.stageFilter = this.value; renderCustomersTab(true)">${filterOptions}</select>
      <div class="cust-actions">
        <button class="btn btn-primary btn-sm" onclick="openCustomerEditor(null)">+ 직접 추가</button>
        <button class="btn btn-secondary btn-sm" onclick="openStageManager()">상태 목록 관리</button>
        <button class="btn btn-secondary btn-sm" onclick="openCounterSettings()">번호 설정${counter ? ` · 다음 ${escapeHtml(type === 'delivery' ? 'K' + String(counter.last + 1).padStart(4, '0') : counter.last + 1)}` : ''}</button>
      </div>
    </div>
    <div class="cust-table-wrap">
      <table class="cust-table">
        <thead><tr><th>${type === 'delivery' ? '박스 번호' : '고객번호'}</th><th>${cols[0].label}</th><th>진행상태</th>${cols.slice(1).map((c) => `<th>${c.label}</th>`).join('')}</tr></thead>
        <tbody>
          ${rows.map((r) => {
            const s = stageById[r.stage_id];
            return `<tr onclick="if (!event.target.closest('select, button')) openCustomerEditor(${jsArg(r.id)})">
              <td class="cust-no">${r.case_no ? escapeHtml(r.case_no) : `<button class="btn btn-secondary btn-sm" onclick="assignCaseNo(${jsArg(r.id)})">번호 받기</button>`}</td>
              <td class="cust-name">${escapeHtml(custValue(r, cols[0]))}${linked(r) ? `<div class="cust-links">${linked(r)}</div>` : ''}</td>
              <td><select class="cust-stage cust-grp-${s ? s.grp : 'none'}" onchange="setCustomerStage(${jsArg(r.id)}, this.value)">${s ? '' : '<option value="">상태 없음</option>'}${stageOptions(r.stage_id)}</select></td>
              ${cols.slice(1).map((c) => `<td>${escapeHtml(c.type === 'date' ? custDate(custValue(r, c)) : custValue(r, c))}</td>`).join('')}
            </tr>`;
          }).join('') || `<tr><td colspan="${cols.length + 2}" class="cust-empty">표시할 고객이 없습니다.</td></tr>`}
        </tbody>
      </table>
    </div>`;
}

function setCustomerType(type) {
  cust.type = type;
  cust.stageFilter = '';
  renderCustomersTab(true);
}

async function setCustomerStage(id, stageId) {
  const { error } = await sb.from('requests').update({ stage_id: stageId ? Number(stageId) : null }).eq('id', id);
  if (error) return uiAlert('상태 변경 오류: ' + error.message);
  await loadDataFromSupabase();
  renderCustomersTab(true);
  showToast('상태를 바꿨습니다.');
}

async function assignCaseNo(id) {
  if (!(await uiConfirm('이 신청에 다음 고객 번호를 매깁니다.', { title: '번호를 받을까요?', okText: '번호 받기' }))) return;
  const { data, error } = await sb.rpc('assign_case_no', { p_id: id });
  if (error) return uiAlert('번호 오류: ' + error.message);
  await Promise.all([loadDataFromSupabase(), loadCustomerMeta()]);
  renderCustomersTab(true);
  showToast(`${data} 번호를 매겼습니다.`);
}

// ---- 편집 창 (기존 건 수정 · 직접 추가) ----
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
  cust.editingId = null;
  renderCustomersTab(true);
}

function openCustomerEditor(id) {
  const r = id ? state.requests.find((x) => x.id === id) : null;
  const type = r ? r.type : cust.type;
  cust.editingId = id;
  const fields = custFields(type).map((c) => {
    const admin = r ? (r.admin_fields || {})[c.key] : '';
    const auto = r && c.auto ? String(c.auto(r, custPayload(r)) ?? '') : '';
    return `<label class="cust-field"><span>${c.label}${auto ? `<small>신청서: ${escapeHtml(c.type === 'date' ? custDate(auto) : auto)}</small>` : ''}</span>
      <input class="form-control" data-cust-field="${c.key}" type="${c.type === 'date' ? 'date' : 'text'}" value="${escapeHtml(admin ?? '')}" placeholder="${auto ? '비워두면 신청서 값' : ''}"></label>`;
  }).join('');
  const numberField = r
    ? `<label class="cust-field"><span>${type === 'delivery' ? '박스 번호 (고객 번호)' : '고객 번호'}<small>직접 고치면 박스 수가 바뀌어도 자동으로 맞추지 않습니다</small></span><input class="form-control" data-cust-field="__case_no" value="${escapeHtml(r.case_no || '')}"></label>`
    : `<div class="cust-field"><span>고객 번호</span>
        <label class="cust-radio"><input type="radio" name="cust-no-mode" value="auto" checked> 다음 번호 자동</label>
        ${type === 'delivery' ? '<label class="cust-radio">박스 수 <input class="form-control cust-small" data-cust-field="__boxes" type="number" min="1" value="1"></label>' : ''}
        <label class="cust-radio"><input type="radio" name="cust-no-mode" value="manual"> 직접 입력 <input class="form-control cust-small" data-cust-field="__case_no" placeholder="${type === 'delivery' ? 'K0301-03' : '2169'}"></label></div>`;
  const summary = r && r.summary ? `<div class="cust-summary">신청 내용: ${escapeHtml(r.summary)}</div>` : '';
  custModal(
    r ? `${type === 'delivery' ? '한국배송' : '이사'} 고객 ${escapeHtml(r.case_no || '')}` : `${type === 'delivery' ? '한국배송' : '이사'} 고객 직접 추가`,
    `${summary}${numberField}${fields}`,
    `<button class="btn btn-primary btn-sm" onclick="saveCustomer()">저장</button>`,
  );
}

async function saveCustomer() {
  const id = cust.editingId;
  const r = id ? state.requests.find((x) => x.id === id) : null;
  const type = r ? r.type : cust.type;
  const get = (k) => {
    const el = document.querySelector(`#cust-modal [data-cust-field="${k}"]`);
    return el ? el.value.trim() : '';
  };
  const admin = { ...((r && r.admin_fields) || {}) };
  custFields(type).forEach((c) => {
    const v = get(c.key);
    if (v) admin[c.key] = v;
    else delete admin[c.key];
  });
  let error;
  if (r) {
    const update = { admin_fields: admin };
    const caseNo = get('__case_no');
    if (caseNo !== (r.case_no || '')) update.case_no = caseNo || null;
    ({ error } = await sb.from('requests').update(update).eq('id', id));
  } else {
    if (!admin.name) return uiAlert('이름을 적어 주세요.');
    const manual = document.querySelector('#cust-modal input[name="cust-no-mode"]:checked').value === 'manual';
    const caseNo = get('__case_no');
    if (manual && !caseNo) return uiAlert('고객 번호를 적어 주세요.');
    ({ error } = await sb.from('requests').insert({
      id: 'man-' + Date.now(),
      type,
      status: 'confirmed', // '신규 요청' 탭에 뜨지 않게
      customer_name: admin.name,
      customer_phone: admin.phone || null,
      customer_email: admin.email || null,
      summary: '관리자가 직접 추가',
      payload: { manual: true, boxCount: Math.max(1, Number(get('__boxes')) || 1) },
      admin_fields: admin,
      case_no: manual ? caseNo : null,
    }));
  }
  if (error) return uiAlert('저장 오류: ' + (error.code === '23505' ? '이미 쓰고 있는 고객 번호입니다.' : error.message));
  await Promise.all([loadDataFromSupabase(), loadCustomerMeta()]);
  closeCustModal();
  showToast('저장했습니다.');
}

// ---- 진행 상태 목록 관리 ----
function openStageManager() {
  const type = cust.type;
  const stages = custStages(type);
  const row = (s, i) => `<div class="stage-row ${s.active ? '' : 'is-hidden'}">
      <div class="stage-move"><button class="btn btn-secondary btn-sm" ${i ? '' : 'disabled'} onclick="moveStage(${s.id}, -1)">▲</button><button class="btn btn-secondary btn-sm" ${i < stages.length - 1 ? '' : 'disabled'} onclick="moveStage(${s.id}, 1)">▼</button></div>
      <input class="form-control" value="${escapeHtml(s.name)}" onchange="updateStage(${s.id}, { name: this.value.trim() })">
      <select class="form-control" onchange="updateStage(${s.id}, { grp: this.value })">${Object.entries(CUST_GROUPS).map(([k, v]) => `<option value="${k}" ${s.grp === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <select class="form-control" onchange="updateStage(${s.id}, { auto_key: this.value || null })">${Object.entries(CUST_AUTO_KEYS).map(([k, v]) => `<option value="${k}" ${(s.auto_key || '') === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <button class="btn btn-secondary btn-sm" onclick="updateStage(${s.id}, { active: ${!s.active} })">${s.active ? '숨기기' : '다시 쓰기'}</button>
    </div>`;
  custModal(
    `${type === 'delivery' ? '한국배송' : '이사'} 진행 상태 목록`,
    `<p class="cust-help">이름·구분·순서를 바꾸면 바로 저장됩니다. 숨긴 상태는 목록에서 빠지지만, 이미 그 상태인 고객은 그대로 남습니다.<br>'자동 전환'이 붙은 상태로는 해당 시점에 자동으로 넘어갑니다 (이미 더 뒤 단계면 그대로).</p>
     <div class="stage-list">${stages.map(row).join('')}</div>
     <div class="stage-add"><input class="form-control" id="stage-new-name" placeholder="새 상태 이름"><select class="form-control" id="stage-new-grp">${Object.entries(CUST_GROUPS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select><button class="btn btn-primary btn-sm" onclick="addStage()">추가</button></div>`,
  );
}
async function updateStage(id, patch) {
  if (patch.name === '') return uiAlert('상태 이름을 비울 수 없습니다.');
  const { error } = await sb.from('request_stages').update(patch).eq('id', id);
  if (error) return uiAlert('저장 오류: ' + (error.code === '23505' ? '같은 자동 전환은 상태 하나에만 붙일 수 있습니다.' : error.message));
  await loadCustomerMeta();
  openStageManager();
}
async function moveStage(id, dir) {
  const list = custStages(cust.type);
  const i = list.findIndex((s) => s.id === id);
  const other = list[i + dir];
  if (!other) return;
  const a = list[i];
  // 구분(To-do 등)이 다른 칸으로 넘어가면 구분도 따라간다
  const patchA = { sort: other.sort, grp: other.grp };
  const patchB = { sort: a.sort, grp: a.grp };
  if (a.sort === other.sort) patchA.sort = other.sort + dir;
  const [e1, e2] = await Promise.all([
    sb.from('request_stages').update(patchA).eq('id', a.id),
    sb.from('request_stages').update(patchB).eq('id', other.id),
  ]);
  if (e1.error || e2.error) return uiAlert('순서 변경 오류: ' + (e1.error || e2.error).message);
  await loadCustomerMeta();
  openStageManager();
}
async function addStage() {
  const name = document.getElementById('stage-new-name').value.trim();
  const grp = document.getElementById('stage-new-grp').value;
  if (!name) return uiAlert('새 상태 이름을 적어 주세요.');
  const same = custStages(cust.type).filter((s) => s.grp === grp);
  const sort = same.length ? Math.max(...same.map((s) => s.sort)) + 1 : 0;
  const { error } = await sb.from('request_stages').insert({ type: cust.type, grp, name, sort });
  if (error) return uiAlert('추가 오류: ' + error.message);
  await loadCustomerMeta();
  openStageManager();
}

// ---- 번호 설정 ----
function openCounterSettings() {
  const row = (type, label, fmt) => {
    const c = cust.counters.find((x) => x.type === type) || { last: 0 };
    return `<label class="cust-field"><span>${label} 다음 번호<small>지금: ${fmt(c.last + 1)}</small></span><input class="form-control" type="number" min="1" data-counter="${type}" value="${c.last + 1}"></label>`;
  };
  custModal('고객 번호 설정',
    `<p class="cust-help">신청이 들어오면 이 번호부터 자동으로 매겨집니다. Notion 등에서 번호를 따로 쓴 경우 다음 번호를 맞춰 주세요.</p>
     ${row('delivery', '한국배송 (K번호)', (n) => 'K' + String(n).padStart(4, '0'))}${row('moving', '이사', (n) => n)}`,
    `<button class="btn btn-primary btn-sm" onclick="saveCounters()">저장</button>`);
}
async function saveCounters() {
  const inputs = [...document.querySelectorAll('#cust-modal [data-counter]')];
  for (const el of inputs) {
    const next = Number(el.value);
    if (!(Number.isInteger(next) && next > 0)) return uiAlert('다음 번호는 1 이상의 정수여야 합니다.');
    const { error } = await sb.from('case_counters').update({ last: next - 1 }).eq('type', el.dataset.counter);
    if (error) return uiAlert('저장 오류: ' + error.message);
  }
  await loadCustomerMeta();
  closeCustModal();
  showToast('번호 설정을 저장했습니다.');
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
      <input class="form-control cust-search customs-search" type="search" placeholder="번호·품목명·키워드 검색 (예: 445, 컴퓨터, mac mini)" value="${escapeHtml(customs.search)}" oninput="customs.search = this.value; renderCustomsTab(true); const el = document.querySelector('.customs-search'); el.focus(); el.setSelectionRange(el.value.length, el.value.length);">
      <div class="cust-actions"><button class="btn btn-secondary btn-sm" onclick="openCustomsItemEditor()">+ 통관품목 추가</button></div>
    </div>
    <p class="cust-help">영문 품명에 키워드가 단어 그대로 들어 있으면 그 번호를 제안합니다. 키워드는 소문자 단수형으로 적어 주세요 (예: t-shirt, mac mini).</p>
    <div class="cust-table-wrap">
      <table class="cust-table customs-table">
        <thead><tr><th>번호</th><th>통관품목명</th><th>HS</th><th>키워드</th></tr></thead>
        <tbody>${items.map((it) => `<tr class="${it.active ? '' : 'is-hidden'}">
          <td class="cust-no">${it.code}</td>
          <td><button class="link-btn" onclick="openCustomsItemEditor(${it.code})">${escapeHtml(it.name)}</button></td>
          <td>${escapeHtml(it.hs_code || '')}</td>
          <td><div class="kw-list">${(kwByCode[it.code] || []).map((k) => `<span class="kw-chip" title="${escapeHtml(k.note || '')}">${escapeHtml(k.keyword)}<button aria-label="${escapeHtml(k.keyword)} 삭제" onclick="deleteKeyword(${k.id}, ${jsArg(k.keyword)})">×</button></span>`).join('')}
            <input class="form-control kw-input" placeholder="+ 키워드" onkeydown="if (event.key === 'Enter') addKeyword(${it.code}, this.value)"></div></td>
        </tr>`).join('') || '<tr><td colspan="4" class="cust-empty">검색 결과가 없습니다.</td></tr>'}</tbody>
      </table>
    </div>`;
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
  const input = [...document.querySelectorAll('.customs-table tr')].find((tr) => tr.querySelector('.cust-no')?.textContent === String(code))?.querySelector('.kw-input');
  if (input) input.focus();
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
    `<label class="cust-field"><span>번호<small>운송사 목록의 번호</small></span><input class="form-control" data-ci="code" type="number" value="${it ? it.code : ''}" ${it ? 'disabled' : ''}></label>
     <label class="cust-field"><span>통관품목명<small>예: 디지털/공구> 컴퓨터</small></span><input class="form-control" data-ci="name" value="${escapeHtml(it ? it.name : '')}"></label>
     <label class="cust-field"><span>HS 코드 앞자리</span><input class="form-control" data-ci="hs_code" value="${escapeHtml(it ? it.hs_code || '' : '')}"></label>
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
