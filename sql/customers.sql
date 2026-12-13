-- 고객 관리 (관리자 화면 '고객 관리' 탭). 12/13 추가.
-- SQL Editor에 전체를 붙여 넣고 한 번 실행한다 (여러 번 실행해도 된다). dev 먼저, demo는 확인 뒤.
--
-- 고객 번호 (Notion 관리 방식 그대로)
--   배송: 박스마다 K번호 하나. 박스 7개면 K0287-93 처럼 범위가 그 신청의 고객 번호가 된다.
--   이사: 신청 하나에 번호 하나 (2169, 2170 …).
--   신청이 들어오면 자동으로 매기고, 전화 문의처럼 직접 만든 건은 관리자가 직접 적을 수도 있다.
--   다음 번호는 case_counters에서 고친다 (관리자 화면의 '번호 설정').
-- 진행 상태
--   request_stages: 배송·이사별 상태 목록 (관리자가 추가·삭제·이름 변경·순서 변경).
--   auto_key가 붙은 상태로는 자동으로 넘어간다: new(신청 접수) · angebot(견적서 발행) · excel(통관 엑셀) · cancel(거절).
--   자동 전환은 앞으로만 간다 (이미 더 뒤 단계면 그대로 둔다). 관리자는 언제든 직접 바꿀 수 있다.

-- 1) 진행 상태 목록
create table if not exists request_stages (
  id bigint generated always as identity primary key,
  type text not null check (type in ('moving', 'delivery')),
  grp text not null check (grp in ('todo', 'in_progress', 'complete')),
  name text not null,
  sort int not null default 0,
  auto_key text check (auto_key in ('new', 'angebot', 'excel', 'cancel')),
  active boolean not null default true -- 지우는 대신 숨긴다 (이 상태였던 기록이 남아 있을 수 있어서)
);
create unique index if not exists request_stages_auto_idx on request_stages (type, auto_key) where auto_key is not null;

-- 처음 한 번만 채운다 (이미 있으면 건드리지 않는다)
insert into request_stages (type, grp, name, sort, auto_key)
select * from (values
  ('delivery', 'todo', '택배 신청 및 문의 상담', 10, 'new'),
  ('delivery', 'todo', '누락된 정보 요청', 20, null),
  ('delivery', 'todo', '진행과정 안내 및 픽업일 확정', 30, null),
  ('delivery', 'in_progress', '신청서 받기', 40, null),
  ('delivery', 'in_progress', '견적서 작성', 50, 'angebot'),
  ('delivery', 'in_progress', '예약금 입금확인', 60, null),
  ('delivery', 'in_progress', '픽업일 예약확정 이메일', 70, null),
  ('delivery', 'in_progress', '물품리스트 및 서류 재요청', 80, null),
  ('delivery', 'in_progress', '엑셀 업로드', 90, 'excel'),
  ('delivery', 'in_progress', '변동사항 확인(고객/추가 인력)', 100, null),
  ('delivery', 'in_progress', '픽업', 110, null),
  ('delivery', 'in_progress', '배송사 발송', 120, null),
  ('delivery', 'in_progress', '배송사 견적받고 영수증 발급', 130, null),
  ('delivery', 'in_progress', '입금 확인', 140, null),
  ('delivery', 'in_progress', '배송사에 출고 요청', 150, null),
  ('delivery', 'in_progress', '한국목적지 도착 확인', 160, null),
  ('delivery', 'complete', '완료', 170, null),
  ('delivery', 'complete', '취소됨', 180, 'cancel'),
  ('moving', 'todo', '이사 신청 및 문의 상담', 10, 'new'),
  ('moving', 'todo', '누락된 정보 요청', 20, null),
  ('moving', 'todo', '진행과정 안내 및 이사날짜 확정', 30, null),
  ('moving', 'in_progress', '물품보관', 40, null),
  ('moving', 'in_progress', '한국택배', 50, null),
  ('moving', 'in_progress', '견적서 작성', 60, 'angebot'),
  ('moving', 'in_progress', '예약확정 이메일', 70, null),
  ('moving', 'in_progress', '기차와 렌트카 예약', 80, null),
  ('moving', 'in_progress', '추가 인력 확보', 90, null),
  ('moving', 'in_progress', '변동사항 확인(고객/추가 인력)', 100, null),
  ('moving', 'in_progress', '이사당일', 110, null),
  ('moving', 'complete', '영수증 발급', 120, null),
  ('moving', 'complete', '입금 확인', 130, null),
  ('moving', 'complete', '완료', 140, null),
  ('moving', 'complete', '취소됨', 150, 'cancel')
) v (type, grp, name, sort, auto_key)
where not exists (select 1 from request_stages);

-- 2) 번호 카운터: 마지막으로 쓴 번호. 다음 번호 = last + 1.
--    Notion 마지막 번호(2026-12-13 기준): 배송 K0300, 이사 2168.
create table if not exists case_counters (
  type text primary key check (type in ('moving', 'delivery')),
  last int not null
);
insert into case_counters values ('delivery', 300), ('moving', 2168) on conflict (type) do nothing;

-- 3) 요청에 관리 칸 추가
alter table requests add column if not exists case_no text unique;        -- 'K0287-93' / '2169'
alter table requests add column if not exists case_start int;             -- 자동으로 매긴 범위 (정렬·박스 수 변경용)
alter table requests add column if not exists case_end int;
alter table requests add column if not exists stage_id bigint references request_stages (id) on delete set null;
alter table requests add column if not exists stage_changed_at timestamptz;
-- 관리자가 적거나 고친 값: 이름·연락처 등 신청서 값을 덮어쓰는 칸과 비고·프푸 배송일 같은 관리 칸.
alter table requests add column if not exists admin_fields jsonb not null default '{}'::jsonb;

-- 4) 번호 모양: K0287 / K0287-93 (같은 백 단위) / K0087-101 (백 단위가 바뀌면 끝 번호 전체)
create or replace function case_label(p_type text, p_start int, p_end int)
returns text
language sql
immutable
as $$
  select case
    when p_type = 'moving' then p_start::text
    when p_end is null or p_end = p_start then 'K' || lpad(p_start::text, 4, '0')
    when p_start / 100 = p_end / 100 then 'K' || lpad(p_start::text, 4, '0') || '-' || lpad((p_end % 100)::text, 2, '0')
    else 'K' || lpad(p_start::text, 4, '0') || '-' || p_end::text
  end;
$$;

-- 배송 박스 수 (최소 1). 관리자가 직접 추가한 건은 payload.boxCount를 쓴다.
create or replace function case_count(p_type text, p_payload jsonb)
returns int
language sql
immutable
as $$
  select case when p_type = 'delivery'
    then greatest(1, coalesce(
      jsonb_array_length(case when jsonb_typeof(p_payload -> 'boxes') = 'array' then p_payload -> 'boxes' end),
      case when jsonb_typeof(p_payload -> 'boxCount') = 'number' then (p_payload ->> 'boxCount')::int end,
      1))
    else 1 end;
$$;

-- 번호 n개를 연속으로 잡는다. 카운터 한 줄을 잠그고 올려서 동시에 들어와도 겹치지 않는다.
create or replace function take_case_numbers(p_type text, p_count int, out o_start int, out o_end int)
language plpgsql
security definer
set search_path = public
as $$
begin
  update case_counters set last = last + greatest(1, p_count) where type = p_type returning last into o_end;
  o_start := o_end - greatest(1, p_count) + 1;
end;
$$;
revoke all on function take_case_numbers(text, int) from public, anon, authenticated;

-- 5) 신청이 들어오면: 번호와 첫 상태를 붙인다. 고객(로그인 안 함)이 보낸 관리 칸 값은 무시한다.
create or replace function requests_before_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_start int;
  v_end int;
begin
  if not is_admin() then
    new.case_no := null;
    new.stage_id := null;
    new.admin_fields := '{}'::jsonb;
  end if;
  if new.case_no is null then
    select o_start, o_end into v_start, v_end from take_case_numbers(new.type, case_count(new.type, new.payload));
    new.case_start := v_start;
    new.case_end := v_end;
    new.case_no := case_label(new.type, v_start, v_end);
  else
    new.case_start := null; -- 직접 적은 번호는 박스 수가 바뀌어도 건드리지 않는다
    new.case_end := null;
  end if;
  if new.stage_id is null then
    select id into new.stage_id from request_stages where type = new.type and auto_key = 'new';
  end if;
  new.stage_changed_at := now();
  return new;
end;
$$;
drop trigger if exists requests_before_insert on requests;
create trigger requests_before_insert before insert on requests for each row execute function requests_before_insert();

-- 6) 고칠 때: 거절하면 '취소됨'으로, 고객이 박스 수를 바꾸면 번호 범위를 맞춘다.
--    줄면 끝 번호를 줄이고(빈 번호는 다시 쓰지 않는다), 늘면 마지막 신청일 때만 이어 붙이고 아니면 새 범위를 받는다.
create or replace function requests_before_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old int;
  v_new int;
  v_start int;
  v_end int;
  v_last int;
begin
  if new.status = 'rejected' and old.status is distinct from 'rejected' then
    select id into new.stage_id from request_stages where type = new.type and auto_key = 'cancel';
  end if;
  if new.stage_id is distinct from old.stage_id then
    new.stage_changed_at := now();
    -- 진행상태가 곧 확정 여부: 취소 → rejected, To-do → pending, 진행 중·완료 → confirmed
    if new.status is not distinct from old.status then
      select case when s.auto_key = 'cancel' then 'rejected' when s.grp = 'todo' then 'pending' else 'confirmed' end
        into new.status from request_stages s where s.id = new.stage_id;
      new.status := coalesce(new.status, old.status);
      if new.status = 'confirmed' and new.confirmed_at is null then
        new.confirmed_at := now();
      end if;
    end if;
  end if;
  if new.type = 'delivery' and new.case_start is not null and new.case_no is not distinct from old.case_no
     and new.payload is distinct from old.payload then -- 신청서(박스 수)가 바뀔 때만
    v_old := new.case_end - new.case_start + 1;
    v_new := case_count(new.type, new.payload);
    if v_new < v_old then
      new.case_end := new.case_start + v_new - 1;
    elsif v_new > v_old then
      select last into v_last from case_counters where type = 'delivery' for update;
      if v_last = new.case_end then
        update case_counters set last = new.case_start + v_new - 1 where type = 'delivery';
        new.case_end := new.case_start + v_new - 1;
      else
        select o_start, o_end into v_start, v_end from take_case_numbers('delivery', v_new);
        new.case_start := v_start;
        new.case_end := v_end;
      end if;
    end if;
    new.case_no := case_label(new.type, new.case_start, new.case_end);
  end if;
  return new;
end;
$$;
drop trigger if exists requests_before_update on requests;
create trigger requests_before_update before update on requests for each row execute function requests_before_update();

-- 7) 자동 전환 (견적서 발행·통관 엑셀). 이미 더 뒤 단계면 그대로 둔다. 관리자만.
create or replace function advance_request_stage(p_id text, p_auto_key text)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  r requests%rowtype;
  v_target request_stages%rowtype;
  v_current request_stages%rowtype;
  rank_of constant jsonb := '{"todo": 0, "in_progress": 1, "complete": 2}';
begin
  if not is_admin() then
    raise exception 'admin only';
  end if;
  select * into r from requests where id = p_id for update;
  if not found then
    raise exception 'request not found';
  end if;
  select * into v_target from request_stages where type = r.type and auto_key = p_auto_key and active;
  if not found then
    return r.stage_id;
  end if;
  select * into v_current from request_stages where id = r.stage_id;
  if found and ((rank_of ->> v_current.grp)::int, v_current.sort) >= ((rank_of ->> v_target.grp)::int, v_target.sort) then
    return r.stage_id;
  end if;
  update requests set stage_id = v_target.id where id = p_id;
  return v_target.id;
end;
$$;
revoke all on function advance_request_stage(text, text) from public, anon;
grant execute on function advance_request_stage(text, text) to authenticated;

-- 8) 견적서 번호: Kundennummer는 이제 고객 번호(case_no)를 쓴다. 이전 customer_no(2101~)는 쓰지 않는다.
create or replace function assign_angebot_numbers(p_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r requests%rowtype;
  v_start int;
  v_end int;
begin
  if not is_admin() then
    raise exception 'admin only';
  end if;
  select * into r from requests where id = p_id for update;
  if not found then
    raise exception 'request not found';
  end if;
  if r.angebot_no is null then
    r.angebot_no := 'AN-' || nextval('angebot_no_seq');
  end if;
  if r.case_no is null then -- 이 기능 전에 들어온 신청
    select o_start, o_end into v_start, v_end from take_case_numbers(r.type, case_count(r.type, r.payload));
    r.case_start := v_start;
    r.case_end := v_end;
    r.case_no := case_label(r.type, v_start, v_end);
  end if;
  update requests set angebot_no = r.angebot_no, case_no = r.case_no, case_start = r.case_start, case_end = r.case_end where id = p_id;
  perform advance_request_stage(p_id, 'angebot');
  return jsonb_build_object('angebot_no', r.angebot_no, 'customer_no', r.case_no);
end;
$$;
revoke all on function assign_angebot_numbers(text) from public, anon;
grant execute on function assign_angebot_numbers(text) to authenticated;

-- 이 기능 전에 들어온 신청: 상태만 붙인다 (번호는 견적서를 발행하거나 관리자가 '번호 받기'를 누를 때 매긴다).
update requests r set stage_id = s.id
  from request_stages s
  where r.stage_id is null and s.type = r.type
    and s.auto_key = case when r.status = 'rejected' then 'cancel' else 'new' end;

-- 관리자가 '번호 받기'를 누를 때 (번호가 없는 신청에 다음 번호를 매긴다)
create or replace function assign_case_no(p_id text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  r requests%rowtype;
  v_start int;
  v_end int;
begin
  if not is_admin() then
    raise exception 'admin only';
  end if;
  select * into r from requests where id = p_id for update;
  if not found then
    raise exception 'request not found';
  end if;
  if r.case_no is not null then
    return r.case_no;
  end if;
  select o_start, o_end into v_start, v_end from take_case_numbers(r.type, case_count(r.type, r.payload));
  update requests set case_start = v_start, case_end = v_end, case_no = case_label(r.type, v_start, v_end) where id = p_id;
  return case_label(r.type, v_start, v_end);
end;
$$;
revoke all on function assign_case_no(text) from public, anon;
grant execute on function assign_case_no(text) to authenticated;

-- 번호 글자 → 범위. 'K0094' → 94~94, 'K0287-93' → 287~293, 'K0087-101' → 87~101, '2169' → 2169. 못 읽으면 null.
create or replace function parse_case_no(p_type text, p_text text, out o_start int, out o_end int)
language plpgsql
immutable
as $$
declare
  m text[];
  a text;
  b text;
begin
  if p_type = 'delivery' then
    m := regexp_match(upper(btrim(coalesce(p_text, ''))), '^K?(\d{1,6})(?:\s*[-~]\s*(\d{1,6}))?$');
  else
    m := regexp_match(btrim(coalesce(p_text, '')), '^(\d{1,6})(?:\s*[-~]\s*(\d{1,6}))?$');
  end if;
  if m is null then
    return;
  end if;
  a := m[1];
  b := m[2];
  o_start := a::int;
  if b is null then
    o_end := o_start;
  elsif length(b) < length(a) then
    o_end := (left(a, length(a) - length(b)) || b)::int; -- 끝자리만 적은 경우 (K0287-93)
  else
    o_end := b::int;
  end if;
  if o_end < o_start then
    o_start := null;
    o_end := null;
  end if;
end;
$$;

-- 관리자가 번호 칸을 고칠 때. 다른 건과 겹치면 겹치는 건부터 뒤로 민다
-- (94를 주면 기존 94는 95로, 95가 있으면 그것도 96으로 … 빈 번호를 만나면 멈춘다).
create or replace function set_case_no(p_id text, p_case_no text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r requests%rowtype;
  v_start int;
  v_end int;
  v_cursor int;
  v_shift int;
  v_moved int := 0;
  o record;
  chain jsonb := '[]'::jsonb;
  i int;
begin
  if not is_admin() then
    raise exception 'admin only';
  end if;
  select * into r from requests where id = p_id for update;
  if not found then
    raise exception 'request not found';
  end if;
  if btrim(coalesce(p_case_no, '')) = '' then
    update requests set case_no = null, case_start = null, case_end = null where id = p_id;
    return jsonb_build_object('case_no', null, 'moved', 0);
  end if;
  select o_start, o_end into v_start, v_end from parse_case_no(r.type, p_case_no);
  if v_start is null then
    raise exception 'invalid_case_no';
  end if;
  -- 밀어야 할 건들을 앞에서부터 모은다
  v_cursor := v_end;
  for o in
    select id, type, case_start, case_end from requests
    where type = r.type and id <> p_id and case_start is not null and case_end >= v_start
    order by case_start
    for update
  loop
    exit when o.case_start > v_cursor;
    v_shift := v_cursor - o.case_start + 1;
    chain := chain || jsonb_build_object('id', o.id, 's', o.case_start + v_shift, 'e', o.case_end + v_shift);
    v_cursor := o.case_end + v_shift;
  end loop;
  -- 고유 번호 충돌을 피하려고 자기 번호를 먼저 비우고, 뒤에서부터 옮긴다
  update requests set case_no = null where id = p_id;
  for i in reverse jsonb_array_length(chain) - 1 .. 0 loop
    update requests set
      case_start = (chain -> i ->> 's')::int,
      case_end = (chain -> i ->> 'e')::int,
      case_no = case_label(r.type, (chain -> i ->> 's')::int, (chain -> i ->> 'e')::int)
    where id = chain -> i ->> 'id';
    v_moved := v_moved + 1;
  end loop;
  update requests set case_start = v_start, case_end = v_end, case_no = case_label(r.type, v_start, v_end) where id = p_id;
  update case_counters set last = greatest(last, (select max(case_end) from requests where type = r.type)) where type = r.type;
  return jsonb_build_object('case_no', case_label(r.type, v_start, v_end), 'moved', v_moved);
end;
$$;
revoke all on function set_case_no(text, text) from public, anon;
grant execute on function set_case_no(text, text) to authenticated;

-- 9) 권한: 관리자만
alter table request_stages enable row level security;
drop policy if exists "관리자만 진행 상태 목록" on request_stages;
create policy "관리자만 진행 상태 목록" on request_stages for all to authenticated using (is_admin()) with check (is_admin());
alter table case_counters enable row level security;
drop policy if exists "관리자만 번호 카운터" on case_counters;
create policy "관리자만 번호 카운터" on case_counters for all to authenticated using (is_admin()) with check (is_admin());

-- 시트 설정 (배송·이사별, 관리자끼리 공유): 열 폭, 열 이름 변경, 추가한 열, 숨긴 열.
--   config 예: {"widths": {"name": 180}, "labels": {"note": "메모"}, "columns": [{"key": "c_1702", "label": "택배사", "kind": "text"}], "hidden": ["ffmDate"]}
--   추가한 열의 값은 requests.admin_fields[key]에 저장된다.
create table if not exists sheet_settings (
  type text primary key check (type in ('moving', 'delivery')),
  config jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
insert into sheet_settings (type) values ('delivery'), ('moving') on conflict (type) do nothing;
alter table sheet_settings enable row level security;
drop policy if exists "관리자만 시트 설정" on sheet_settings;
create policy "관리자만 시트 설정" on sheet_settings for all to authenticated using (is_admin()) with check (is_admin());

-- 관리자는 상세 팝업에서 건을 지울 수 있다 (신청서로 들어온 건 포함. 수정 이력도 함께 지워진다)
drop policy if exists "관리자만 직접 추가한 건 삭제" on requests;
drop policy if exists "관리자만 요청 삭제" on requests;
create policy "관리자만 요청 삭제" on requests for delete to authenticated using (is_admin());

comment on table request_stages is '진행 상태 목록 (배송·이사별). auto_key: 자동 전환 대상';
comment on table case_counters is '고객 번호 카운터: 마지막으로 쓴 번호 (배송 K번호, 이사 번호)';
comment on column requests.case_no is '고객 번호: 배송 K0287-93 (박스 번호 범위), 이사 2169';
comment on column requests.admin_fields is '관리자가 적거나 고친 값 (이름·연락처 덮어쓰기, 비고·프푸 배송일 등)';
comment on column requests.customer_no is '(사용 안 함) 이전 견적서 고객 번호. case_no로 바뀜';
