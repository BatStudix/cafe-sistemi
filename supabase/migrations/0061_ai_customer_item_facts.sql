-- FAZ 5 (ek) — Müşteri asistanı için "gerçek" alanlar: liste fiyatı (indirim/teklif gösterimi). Fiyat, indirim yüzdesi ve
-- "en çok tercih edilen" bilgisi artık modelin ağzından değil Worker tarafından bu verilerle yazılır (uydurma engeli).
create or replace function ai_customer_begin(p_qr_token uuid, p_client text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t tables%rowtype; r restaurants%rowtype; v_call uuid; v_items jsonb; v_salon text; v_branch text; v_wait int; v_dev text := left(regexp_replace(coalesce(p_client, '-'), '[^A-Za-z0-9_-]', '', 'g'), 64);
begin
  select * into t from tables where qr_token = p_qr_token;
  if not found then raise exception 'INVALID_TABLE'; end if;
  v_wait := greatest(_ai_session_gate('T:' || p_qr_token::text, 45), _ai_session_gate('D:' || p_qr_token::text || ':' || v_dev, 15));
  if v_wait > 0 then return jsonb_build_object('ok', false, 'error', 'RATE_LIMITED', 'retry_after', v_wait); end if;
  select * into r from restaurants where id = t.restaurant_id;
  select name into v_salon from salons where id = t.salon_id;
  select name into v_branch from branches where id = t.branch_id;
  v_call := _ai_consume(t.restaurant_id, 'CUSTOMER', p_qr_token::text || ':' || v_dev, t.branch_id, t.id);
  select coalesce(jsonb_agg(x order by (x->>'popular')::boolean desc, x->>'name'), '[]'::jsonb) into v_items from (
    select jsonb_build_object('id', mi.id, 'name', mi.name, 'description', left(coalesce(mi.description, ''), 160), 'price', coalesce(mi.discounted_price, mi.price), 'list_price', mi.price,
             'category', mc.name, 'tags', mi.tags, 'ingredients', mi.ingredients, 'allergens', mi.allergens, 'dietary', mi.dietary_tags,
             'temperature', mi.temperature, 'sweetness', mi.sweetness, 'spice', mi.spice_level, 'popular', mi.is_popular) as x
    from menu_items mi join menu_categories mc on mc.id = mi.category_id
    where mi.restaurant_id = t.restaurant_id and mi.is_available and mc.is_active and (mi.branch_id is null or mi.branch_id = t.branch_id) and (mc.branch_id is null or mc.branch_id = t.branch_id)
    order by mi.is_popular desc, mi.name limit 150) q;
  return jsonb_build_object('ok', true, 'call_id', v_call, 'restaurant', r.name, 'table', jsonb_build_object('label', t.label, 'salon', v_salon, 'area', t.area, 'capacity', t.capacity), 'branch', v_branch,
                            'currency', r.default_currency, 'locale', r.default_locale, 'items', v_items);
end $$;
revoke all on function ai_customer_begin(uuid, text) from public;
grant execute on function ai_customer_begin(uuid, text) to anon, authenticated;

