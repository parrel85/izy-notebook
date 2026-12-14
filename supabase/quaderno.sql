-- =====================================================================
-- Quaderno: schema per la sincronizzazione nel cloud (Supabase)
-- =====================================================================
-- Dove incollarlo:
--   1. Dashboard Supabase > SQL Editor > New query.
--   2. Incolla tutto questo file e premi Run.
--   3. Si può rieseguire in qualsiasi momento: è idempotente.
--
-- Passo manuale DOPO l'esecuzione (non si può fare da SQL):
--   Project Settings > API (o Data API) > "Exposed schemas":
--   aggiungi `quaderno` all'elenco (accanto a `public`) e salva.
--   Senza questo passo PostgREST risponde 406 / "schema not found".
--
-- Contenuto: tabelle notes e notebooks con RLS per utente, funzione
-- push_note (scrittura con controllo di revisione), bucket privato
-- `quaderno` con policy per cartella utente, storage_usage() e
-- public.ping() (usabile anche da anon, per la sveglia del progetto).
-- =====================================================================

create schema if not exists quaderno;

-- ---------------------------------------------------------------------
-- Tabelle
-- ---------------------------------------------------------------------
create table if not exists quaderno.notes (
  user_id    uuid        not null default auth.uid(),
  id         text        not null,
  path       text        not null default '',
  nb         text        not null default '',
  title      text        not null default '',
  body       text        not null default '',
  created    timestamptz,
  modified   timestamptz,
  deleted    boolean     not null default false,
  rev        bigint      not null default 1,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, id)
);

create table if not exists quaderno.notebooks (
  user_id    uuid        not null default auth.uid(),
  name       text        not null,
  deleted    boolean     not null default false,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, name)
);

-- Per la lettura incrementale (updated_at > lastPull - 60 s)
create index if not exists notes_updated_idx on quaderno.notes (user_id, updated_at);
create index if not exists notebooks_updated_idx on quaderno.notebooks (user_id, updated_at);

-- ---------------------------------------------------------------------
-- Trigger: updated_at e rev li decide sempre il server
-- ---------------------------------------------------------------------
create or replace function quaderno.touch() returns trigger
language plpgsql as $$
begin
  new.updated_at := clock_timestamp();
  if tg_op = 'INSERT' then
    new.rev := 1;
  else
    new.rev := old.rev + 1;
  end if;
  return new;
end
$$;

create or replace function quaderno.touch_notebook() returns trigger
language plpgsql as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end
$$;

drop trigger if exists touch on quaderno.notes;
create trigger touch before insert or update on quaderno.notes
  for each row execute function quaderno.touch();

drop trigger if exists touch on quaderno.notebooks;
create trigger touch before insert or update on quaderno.notebooks
  for each row execute function quaderno.touch_notebook();

-- ---------------------------------------------------------------------
-- RLS e permessi: ognuno vede e scrive solo le proprie righe; niente delete
-- ---------------------------------------------------------------------
alter table quaderno.notes enable row level security;
alter table quaderno.notebooks enable row level security;

drop policy if exists notes_select on quaderno.notes;
create policy notes_select on quaderno.notes for select to authenticated
  using (user_id = auth.uid());
drop policy if exists notes_insert on quaderno.notes;
create policy notes_insert on quaderno.notes for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists notes_update on quaderno.notes;
create policy notes_update on quaderno.notes for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists notebooks_select on quaderno.notebooks;
create policy notebooks_select on quaderno.notebooks for select to authenticated
  using (user_id = auth.uid());
drop policy if exists notebooks_insert on quaderno.notebooks;
create policy notebooks_insert on quaderno.notebooks for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists notebooks_update on quaderno.notebooks;
create policy notebooks_update on quaderno.notebooks for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

revoke all on quaderno.notes, quaderno.notebooks from public, anon, authenticated;
grant usage on schema quaderno to authenticated;
grant select, insert, update on quaderno.notes, quaderno.notebooks to authenticated;

-- ---------------------------------------------------------------------
-- push_note: scrittura con controllo di revisione (security invoker: vale la RLS)
--   p_base_rev = 0  -> "mi aspetto che la nota non esista"
--   riga assente e base 0      -> insert, rev = 1
--   rev attuale = p_base_rev   -> update, rev = rev + 1
--   altrimenti                 -> {"conflict":true,"row":<riga attuale | null>}
-- Esito positivo: {"ok":true,"row":<riga scritta>}
-- ---------------------------------------------------------------------
create or replace function quaderno.push_note(
  p_id text, p_base_rev bigint, p_path text, p_nb text, p_title text,
  p_body text, p_created timestamptz, p_modified timestamptz, p_deleted boolean
) returns jsonb
language plpgsql security invoker
set search_path = quaderno, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_row quaderno.notes;
begin
  if v_uid is null then
    raise exception 'non autenticato' using errcode = '28000';
  end if;

  if p_base_rev = 0 then
    begin
      insert into quaderno.notes (user_id, id, path, nb, title, body, created, modified, deleted)
      values (v_uid, p_id, p_path, p_nb, p_title, p_body, p_created, p_modified, coalesce(p_deleted, false))
      returning * into v_row;
      return jsonb_build_object('ok', true, 'row', to_jsonb(v_row));
    exception when unique_violation then
      null; -- esiste già: conflitto, sotto
    end;
  else
    update quaderno.notes
       set path = p_path, nb = p_nb, title = p_title, body = p_body,
           created = p_created, modified = p_modified, deleted = coalesce(p_deleted, false)
     where user_id = v_uid and id = p_id and rev = p_base_rev
    returning * into v_row;
    if found then
      return jsonb_build_object('ok', true, 'row', to_jsonb(v_row));
    end if;
  end if;

  select * into v_row from quaderno.notes where user_id = v_uid and id = p_id;
  if found then
    return jsonb_build_object('conflict', true, 'row', to_jsonb(v_row));
  end if;
  return jsonb_build_object('conflict', true, 'row', null);
end
$$;

revoke all on function quaderno.push_note(text, bigint, text, text, text, text, timestamptz, timestamptz, boolean) from public, anon;
grant execute on function quaderno.push_note(text, bigint, text, text, text, text, timestamptz, timestamptz, boolean) to authenticated;

-- ---------------------------------------------------------------------
-- Storage: bucket privato `quaderno`, oggetti sotto {user_id}/...
-- Solo lettura e inserimento; nessuna modifica o cancellazione.
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('quaderno', 'quaderno', false)
on conflict do nothing;

drop policy if exists quaderno_select on storage.objects;
create policy quaderno_select on storage.objects for select to authenticated
  using (bucket_id = 'quaderno' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists quaderno_insert on storage.objects;
create policy quaderno_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'quaderno' and (storage.foldername(name))[1] = auth.uid()::text);

-- Byte usati dall'utente nel bucket (per l'avviso oltre 800 MB)
create or replace function quaderno.storage_usage() returns bigint
language sql stable security invoker
set search_path = pg_temp
as $$
  select coalesce(sum((metadata->>'size')::bigint), 0)::bigint
    from storage.objects
   where bucket_id = 'quaderno'
$$;

revoke all on function quaderno.storage_usage() from public, anon;
grant execute on function quaderno.storage_usage() to authenticated;

-- ---------------------------------------------------------------------
-- public.ping(): risposta minima, anche da anon (sveglia del progetto)
-- ---------------------------------------------------------------------
create or replace function public.ping() returns timestamptz
language sql stable
as $$ select now() $$;

grant execute on function public.ping() to anon, authenticated;
