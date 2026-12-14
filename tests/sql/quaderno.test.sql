-- Test di supabase/quaderno.sql. Eseguito da run.sh con ON_ERROR_STOP.
\set A '''aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'''
\set B '''bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'''

insert into auth.users (id) values (:A), (:B);

-- push nuova (base 0), poi aggiornamento, poi conflitti; il tutto come utente A
set role authenticated;
select set_config('request.jwt.claim.sub', :A, false) \gset

do $$
declare r jsonb; r1_updated timestamptz; r2_updated timestamptz;
begin
  -- nuova
  r := quaderno.push_note('n1', 0, 'Quaderno/uno.md', 'Quaderno', 'Uno', 'corpo', now(), now(), false);
  assert (r->>'ok')::boolean, 'push nuova: ok atteso: ' || r::text;
  assert (r->'row'->>'rev')::bigint = 1, 'push nuova: rev=1 atteso: ' || r::text;
  assert r->'row'->>'user_id' = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'user_id deve essere auth.uid()';
  r1_updated := (r->'row'->>'updated_at')::timestamptz;

  -- aggiornamento con base 1
  r := quaderno.push_note('n1', 1, 'Quaderno/uno.md', 'Quaderno', 'Uno', 'corpo 2', now(), now(), false);
  assert (r->>'ok')::boolean, 'push base 1: ok atteso: ' || r::text;
  assert (r->'row'->>'rev')::bigint = 2, 'push base 1: rev=2 atteso: ' || r::text;
  assert r->'row'->>'body' = 'corpo 2', 'body aggiornato';
  r2_updated := (r->'row'->>'updated_at')::timestamptz;
  assert r2_updated > r1_updated, 'updated_at deve crescere';

  -- base 1 di nuovo: conflitto con la riga attuale
  r := quaderno.push_note('n1', 1, 'Quaderno/uno.md', 'Quaderno', 'Uno', 'altro', now(), now(), false);
  assert (r->>'conflict')::boolean, 'conflitto atteso: ' || r::text;
  assert r->>'ok' is null, 'in conflitto non c''è ok';
  assert (r->'row'->>'rev')::bigint = 2, 'conflitto: row.rev=2 atteso: ' || r::text;
  assert r->'row'->>'body' = 'corpo 2', 'il conflitto non modifica la riga';

  -- base 0 su id esistente: conflitto
  r := quaderno.push_note('n1', 0, 'x.md', 'Q', 'T', 'b', now(), now(), false);
  assert (r->>'conflict')::boolean, 'base 0 su esistente: conflitto atteso: ' || r::text;
  assert (r->'row'->>'rev')::bigint = 2, 'base 0 su esistente: row attuale';

  -- base > 0 su id assente: conflitto con row null
  r := quaderno.push_note('nx', 3, 'x.md', 'Q', 'T', 'b', now(), now(), false);
  assert (r->>'conflict')::boolean, 'base>0 su assente: conflitto atteso: ' || r::text;
  assert r->'row' = 'null'::jsonb, 'base>0 su assente: row null atteso: ' || r::text;
  assert not exists (select 1 from quaderno.notes where id = 'nx'), 'nessuna riga creata';

  -- lapide: deleted=true con base corretta
  r := quaderno.push_note('n1', 2, 'Quaderno/uno.md', 'Quaderno', 'Uno', 'corpo 2', now(), now(), true);
  assert (r->>'ok')::boolean and (r->'row'->>'deleted')::boolean and (r->'row'->>'rev')::bigint = 3,
    'lapide: ' || r::text;

  -- quaderni: updated_at valorizzato dal trigger
  insert into quaderno.notebooks (name) values ('Lavoro');
  assert (select updated_at from quaderno.notebooks where name = 'Lavoro') is not null, 'notebooks.updated_at';
end $$;

-- utente B: non vede la riga di A, e il suo push sullo stesso id crea una riga sua
select set_config('request.jwt.claim.sub', :B, false) \gset
do $$
declare r jsonb;
begin
  assert (select count(*) from quaderno.notes) = 0, 'B non deve vedere le note di A';
  assert (select count(*) from quaderno.notebooks) = 0, 'B non deve vedere i quaderni di A';
  r := quaderno.push_note('n1', 0, 'b.md', 'Q', 'Di B', 'b', now(), now(), false);
  assert (r->>'ok')::boolean and (r->'row'->>'rev')::bigint = 1, 'B crea la sua riga: ' || r::text;
  assert r->'row'->>'user_id' = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'riga di B è di B';
  assert (select count(*) from quaderno.notes) = 1, 'B vede solo la sua';
  -- B non può scrivere una riga a nome di A
  begin
    insert into quaderno.notes (user_id, id, path, nb, title, body, created, modified)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'furto', 'p', 'q', 't', 'b', now(), now());
    assert false, 'insert a nome di A doveva fallire';
  exception when insufficient_privilege then null;
  end;
  -- né aggiornare quella di A (0 righe toccate)
  update quaderno.notes set body = 'hack' where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  -- né cancellare (nessun grant delete)
  begin
    delete from quaderno.notes;
    assert false, 'delete doveva fallire';
  exception when insufficient_privilege then null;
  end;
end $$;

-- A vede ancora la sua riga intatta
select set_config('request.jwt.claim.sub', :A, false) \gset
do $$
begin
  assert (select count(*) from quaderno.notes) = 1, 'A vede solo la sua';
  assert (select body from quaderno.notes where id = 'n1') = 'corpo 2', 'riga di A intatta';
end $$;

-- anon: nessun accesso alle tabelle, ma ping() sì
reset role;
set role anon;
select set_config('request.jwt.claim.sub', '', false) \gset
do $$
declare t timestamptz;
begin
  begin
    perform 1 from quaderno.notes;
    assert false, 'anon non deve poter leggere quaderno.notes';
  exception when insufficient_privilege then null;
  end;
  t := public.ping();
  assert t is not null, 'ping() deve rispondere ad anon';
end $$;

-- Storage: prefisso altrui rifiutato, proprio accettato; storage_usage somma le sole sue
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', :A, false) \gset
do $$
begin
  assert exists (select 1 from storage.buckets where id = 'quaderno' and public = false), 'bucket privato quaderno';
  begin
    insert into storage.objects (bucket_id, name, owner, metadata)
    values ('quaderno', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/img/x.png', auth.uid(), '{"size": 5}');
    assert false, 'insert con prefisso altrui doveva fallire';
  exception when insufficient_privilege then null;
  end;
  insert into storage.objects (bucket_id, name, owner, metadata)
  values ('quaderno', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/img/a.png', auth.uid(), '{"size": 100}'),
         ('quaderno', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/img/b.png', auth.uid(), '{"size": 250}');
  -- update e delete non permessi (nessuna policy: 0 righe toccate)
  update storage.objects set name = name || 'x';
  assert (select count(*) from storage.objects) = 2, 'update/delete non devono incidere';
  delete from storage.objects;
  assert (select count(*) from storage.objects) = 2, 'delete senza policy non cancella';
end $$;

select set_config('request.jwt.claim.sub', :B, false) \gset
do $$
begin
  insert into storage.objects (bucket_id, name, owner, metadata)
  values ('quaderno', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/img/c.png', auth.uid(), '{"size": 7}');
  assert quaderno.storage_usage() = 7, 'B: usage = solo i suoi 7 byte, trovato ' || quaderno.storage_usage();
end $$;
select set_config('request.jwt.claim.sub', :A, false) \gset
do $$
begin
  assert quaderno.storage_usage() = 350, 'A: usage = 350, trovato ' || quaderno.storage_usage();
end $$;

-- rieseguire quaderno.sql non dà errori e non rompe i permessi
reset role;
\ir ../../supabase/quaderno.sql
set role authenticated;
select set_config('request.jwt.claim.sub', :A, false) \gset
do $$
declare r jsonb;
begin
  r := quaderno.push_note('n1', 3, 'Quaderno/uno.md', 'Quaderno', 'Uno', 'dopo rerun', now(), now(), false);
  assert (r->>'ok')::boolean and (r->'row'->>'rev')::bigint = 4, 'push dopo rerun: ' || r::text;
  assert quaderno.storage_usage() = 350, 'usage dopo rerun';
end $$;
reset role;
