-- FAZ P0 — Personel push bildirimi ihlali kapatma.
-- Bulgu: send-push-notification Edge Function kimlik doğrulamasızdı ve bildirim metnini İSTEMCİDEN gelen tableLabel ile yazıyordu;
-- QR'ı olan herkes (branch_id get_table_by_qr_token ile görünür) o şubenin tüm personel cihazlarına sahte metin gönderebilirdi.
-- Çözüm: (1) push yalnızca GERÇEK, taze ve daha önce push'lanmamış bir müşteri isteğine bağlıdır (sunucu claim eder, etiket DB'den okunur),
--        (2) aynı masa+tip isteği 30 sn içinde tekrar eklenemez (anon/authenticated için DB seviyesinde bekleme).
alter table customer_requests add column if not exists push_sent_at timestamptz;

create or replace function guard_customer_request_cooldown() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('role', true), '') in ('anon', 'authenticated') and exists (   -- (definer içinde current_user sahibi gösterir; istemci rolü 'role' ayarındadır)
    select 1 from customer_requests where table_id = new.table_id and type = new.type and created_at > now() - interval '30 seconds') then
    raise exception 'REQUEST_COOLDOWN';
  end if;
  return new;
end $$;
revoke all on function guard_customer_request_cooldown() from public, anon, authenticated;
drop trigger if exists trg_customer_request_cooldown on customer_requests;
create trigger trg_customer_request_cooldown before insert on customer_requests for each row execute function guard_customer_request_cooldown();

-- Edge Function (service_role) çağırır: son 2 dk içindeki, henüz push'lanmamış BEKLEYEN isteği atomik olarak "push edildi" işaretler.
create or replace function claim_customer_request_push(p_branch uuid, p_table uuid, p_type text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r customer_requests%rowtype; v_label text;
begin
  select * into r from customer_requests
    where branch_id = p_branch and table_id = p_table and type::text = p_type and status = 'PENDING' and push_sent_at is null and created_at > now() - interval '2 minutes'
    order by created_at desc limit 1 for update skip locked;
  if not found then return null; end if;
  update customer_requests set push_sent_at = now() where id = r.id;
  select label into v_label from tables where id = r.table_id;
  return jsonb_build_object('request_id', r.id, 'table_label', v_label, 'branch_id', r.branch_id, 'type', r.type::text);
end $$;
revoke all on function claim_customer_request_push(uuid, uuid, text) from public, anon, authenticated;
