-- FAZ 5 (ek) — Yönetici asistanı için SİPARİŞ aracı: "bugünkü siparişler" ve "1 numaralı masa ne sipariş etti?" gibi sorular gerçek
-- siparişlerden cevaplanır (durum, saat, toplam, kalemler). İzin: can_view_sales; şubeye bağlı personel yalnızca kendi şubesi.
create or replace function ai_manager_orders(p_restaurant uuid, p_branch uuid, p_from date, p_to date, p_table_label text default null, p_limit int default 15)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_branch uuid; v_tz text; v_lim int := greatest(1, least(coalesce(p_limit, 15), 30)); v_from timestamptz; v_to timestamptz; v_label text := nullif(btrim(p_table_label), ''); v_out jsonb;
begin
  if auth.uid() is null or not auth_can(p_restaurant, 'can_view_sales') then raise exception 'PERMISSION_DENIED'; end if;
  if p_to < p_from or p_to - p_from > 400 then raise exception 'INVALID_DATE_RANGE'; end if;
  v_branch := _report_branch(p_restaurant, p_branch);
  select coalesce(timezone, 'Europe/Istanbul') into v_tz from restaurants where id = p_restaurant;
  v_from := p_from::timestamp at time zone v_tz; v_to := (p_to + 1)::timestamp at time zone v_tz;

  with base as (
    select o.*, t.label as table_label from orders o left join tables t on t.id = o.table_id
    where o.restaurant_id = p_restaurant and (v_branch is null or o.branch_id = v_branch) and o.created_at >= v_from and o.created_at < v_to
      and (v_label is null or lower(t.label) = lower(v_label) or regexp_replace(coalesce(t.label, ''), '\D', '', 'g') = regexp_replace(v_label, '\D', '', 'g') and regexp_replace(v_label, '\D', '', 'g') <> '')),
  st as (select status::text s, count(*)::int n from base group by status),
  lst as (select * from base order by created_at desc limit v_lim)
  select jsonb_build_object(
    'table_label', v_label,
    'total_orders', (select count(*) from base),
    'open_orders', (select count(*) from base where status::text not in ('PAID', 'CLOSED', 'CANCELLED', 'VOIDED', 'REFUNDED')),
    'by_status', coalesce((select jsonb_object_agg(s, n) from st), '{}'::jsonb),
    'orders', coalesce((select jsonb_agg(jsonb_build_object(
        'order_number', l.order_number, 'status', l.status, 'created_at', l.created_at, 'table_label', l.table_label, 'order_type', l.order_type,
        'total', l.total, 'paid_total', l.paid_total,
        'open', l.status::text not in ('PAID', 'CLOSED', 'CANCELLED', 'VOIDED', 'REFUNDED'),
        'items', coalesce((select jsonb_agg(jsonb_build_object('name', coalesce(oi.item_name, mi.name), 'quantity', oi.quantity, 'notes', left(oi.notes, 80)) order by oi.created_at)
                            from (select * from order_items where order_id = l.id order by created_at limit 15) oi left join menu_items mi on mi.id = oi.menu_item_id), '[]'::jsonb))
        order by l.created_at desc) from lst l), '[]'::jsonb)) into v_out;
  return v_out;
end $$;
revoke all on function ai_manager_orders(uuid, uuid, date, date, text, int) from public, anon;
grant execute on function ai_manager_orders(uuid, uuid, date, date, text, int) to authenticated;
