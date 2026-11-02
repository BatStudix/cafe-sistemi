-- FAZ 5 (ek) — Yönetici asistanı için MENÜ aracı. Önceden asistanın menü verisi yoktu ve "menüde ne var?" sorusunda
-- ürün/fiyat UYDURUYORDU. Artık gerçek menü bu RPC ile okunur (maliyet/kâr YOK; yalnızca ad, kategori, fiyat, satışta mı).
create or replace function ai_manager_menu(p_restaurant uuid, p_branch uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_branch uuid; v_out jsonb; v_total int;
begin
  if auth.uid() is null or not auth_can(p_restaurant, 'can_view_sales') then raise exception 'PERMISSION_DENIED'; end if;
  v_branch := _report_branch(p_restaurant, p_branch);
  select count(*) into v_total from menu_items mi where mi.restaurant_id = p_restaurant and (v_branch is null or mi.branch_id is null or mi.branch_id = v_branch);
  select coalesce(jsonb_agg(jsonb_build_object('category', category, 'items', items) order by sort_order, category), '[]'::jsonb) into v_out from (
    select mc.name category, min(mc.sort_order) sort_order,
           (array_agg(jsonb_build_object('name', mi.name, 'price', coalesce(mi.discounted_price, mi.price), 'available', mi.is_available) order by mi.sort_order, mi.name))[1:40] items
    from menu_items mi join menu_categories mc on mc.id = mi.category_id
    where mi.restaurant_id = p_restaurant and (v_branch is null or mi.branch_id is null or mi.branch_id = v_branch)
    group by mc.id, mc.name limit 30) q;
  return jsonb_build_object('total_items', v_total, 'categories', v_out);
end $$;
revoke all on function ai_manager_menu(uuid, uuid) from public, anon;
grant execute on function ai_manager_menu(uuid, uuid) to authenticated;
