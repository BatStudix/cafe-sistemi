-- FAZ 6 — Plan limitleri TEK kaynaktan: plan_features (0036). Abonelik satırındaki limit kolonları (max_tables, max_staff, ...) —
-- ki bunları enforce_*_limit tetikleyicileri okur — plan değişince/oluşunca plan_features'tan doldurulur. Böylece Edge Function'lardaki
-- sabit tablolar ve istemci tablosu yalnızca yedek/gösterim olur; gerçek değer veritabanındadır ve yapılandırılabilir.
-- NULL limit_value = sınırsız (999999).
create or replace function sync_subscription_limits()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_unl int := 999999;
begin
  if tg_op = 'UPDATE' and new.plan is not distinct from old.plan and coalesce(current_setting('servio.resync', true), '') <> '1' then return new; end if;
  new.max_branches := coalesce((select case when enabled then coalesce(limit_value, v_unl) end from plan_features where plan = new.plan and feature_key = 'max_branches'), new.max_branches);
  new.max_tables := coalesce((select case when enabled then coalesce(limit_value, v_unl) end from plan_features where plan = new.plan and feature_key = 'max_tables'), new.max_tables);
  new.max_staff := coalesce((select case when enabled then coalesce(limit_value, v_unl) end from plan_features where plan = new.plan and feature_key = 'max_staff'), new.max_staff);
  new.max_salons := coalesce((select case when enabled then coalesce(limit_value, v_unl) end from plan_features where plan = new.plan and feature_key = 'max_salons'), new.max_salons);
  new.ai_monthly_quota := coalesce((select case when enabled then coalesce(limit_value, v_unl) end from plan_features where plan = new.plan and feature_key = 'ai_monthly_quota'), new.ai_monthly_quota);
  new.advanced_analytics := coalesce((select enabled from plan_features where plan = new.plan and feature_key = 'advanced_analytics'), new.advanced_analytics);
  return new;
end;
$$;
create trigger trg_sync_subscription_limits before insert or update on subscriptions for each row execute function sync_subscription_limits();

-- plan_features değiştirildikten sonra mevcut abonelikleri yeniden eşitler (yalnızca service_role / bakım; istemciye AÇIK DEĞİL).
create or replace function resync_plan_limits(p_plan subscription_plan default null)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform set_config('servio.resync', '1', true);
  update subscriptions s set plan = s.plan where p_plan is null or s.plan = p_plan;
  perform set_config('servio.resync', '', true);
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function resync_plan_limits(subscription_plan) from public, anon, authenticated;
