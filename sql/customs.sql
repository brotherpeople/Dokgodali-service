-- 통관품목 번호 (대량등록 엑셀 O열 '통관품목 번호'). 12/13 추가.
-- SQL Editor에 전체를 붙여 넣고 한 번 실행한다 (여러 번 실행해도 된다). dev 먼저, demo는 확인 뒤.
-- 품목 목록과 키워드 초안은 공개 저장소에 두지 않고 internal/customs_seed.sql로 넣는다.
--
-- 흐름: 관리자 화면이 물품 영문 품명을 customs_keywords와 대조해 번호를 제안한다 (못 찾으면 빈칸).
--       관리자가 확인·수정한 번호는 신청서 물품에 저장되고 엑셀에 나간다.
--       새 품명을 키워드로 등록하면 다음 신청부터 자동으로 채워진다.

-- 1) 통관품목: 운송사 목록 그대로 (번호, '대분류> 품목', HS 코드 앞자리). 목록이 바뀔 때만 고친다.
create table if not exists customs_items (
  code int primary key,
  name text not null,
  hs_code text,
  active boolean not null default true, -- 운송사 목록에서 빠지면 지우지 말고 false로
  updated_at timestamptz not null default now()
);

-- 2) 키워드 → 번호. 소문자·공백 하나로 맞춰 저장한다 ('Mac  Mini' → 'mac mini').
--    단수형으로 적는다 (복수형 shirts·boxes는 대조할 때 함께 잡는다).
create table if not exists customs_keywords (
  id bigint generated always as identity primary key,
  keyword text not null unique check (keyword = lower(regexp_replace(btrim(keyword), '\s+', ' ', 'g')) and keyword <> ''),
  code int not null references customs_items (code) on update cascade,
  note text,
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now()
);
create index if not exists customs_keywords_code_idx on customs_keywords (code);

-- 3) 권한: 관리자만 읽고 쓴다 (고객 신청 페이지는 쓰지 않는다).
alter table customs_items enable row level security;
drop policy if exists "관리자만 통관품목 읽기·쓰기" on customs_items;
create policy "관리자만 통관품목 읽기·쓰기" on customs_items for all to authenticated using (is_admin()) with check (is_admin());

alter table customs_keywords enable row level security;
drop policy if exists "관리자만 통관 키워드 읽기·쓰기" on customs_keywords;
create policy "관리자만 통관 키워드 읽기·쓰기" on customs_keywords for all to authenticated using (is_admin()) with check (is_admin());

-- 4) 수정 시각·수정자 자동 기록
create or replace function customs_touch()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  if tg_table_name = 'customs_keywords' then
    new.updated_by = coalesce(auth.uid(), new.updated_by);
  end if;
  return new;
end;
$$;
drop trigger if exists customs_items_touch on customs_items;
create trigger customs_items_touch before update on customs_items for each row execute function customs_touch();
drop trigger if exists customs_keywords_touch on customs_keywords;
create trigger customs_keywords_touch before update on customs_keywords for each row execute function customs_touch();

comment on table customs_items is '통관품목 목록 (대량등록 엑셀 O열 번호). 운송사 목록 그대로';
comment on table customs_keywords is '영문 품명 키워드 → 통관품목 번호. 관리자가 계속 추가한다';
