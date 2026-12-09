begin;

create schema if not exists foto_duo;
revoke all on schema foto_duo from public, anon, authenticated;

create table if not exists foto_duo.turn_rooms (
  id uuid primary key default gen_random_uuid(),
  host uuid not null,
  guest uuid,
  expires_at timestamptz not null default (clock_timestamp() + interval '30 minutes'),
  host_count smallint not null default 0 check (host_count between 0 and 3),
  guest_count smallint not null default 0 check (guest_count between 0 and 3),
  check (guest_count = 0 or host_count = 3),
  revision bigint not null default 0
);

create table if not exists foto_duo.turn_photos (
  room_id uuid not null references foto_duo.turn_rooms on delete cascade,
  shot smallint not null check (shot between 1 and 3),
  slot smallint not null check (slot in (1, 2)),
  jpeg text not null,
  primary key (room_id, shot, slot)
);

alter table foto_duo.turn_rooms enable row level security;
alter table foto_duo.turn_photos enable row level security;
create index if not exists turn_rooms_expiration on foto_duo.turn_rooms (expires_at);

create or replace function public.foto_duo_turn(
  p_action text,
  p_member uuid,
  p_room uuid default null,
  p_shot int default null,
  p_image text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  room foto_duo.turn_rooms%rowtype;
  slot_no smallint;
  own_count smallint;
  images jsonb;
begin
  if p_member is null or p_action is null then
    raise exception 'invalid_action';
  end if;

  if p_action = 'create' then
    insert into foto_duo.turn_rooms (host) values (p_member) returning * into room;
  else
    select * into room from foto_duo.turn_rooms where id = p_room for update;
    if not found or room.expires_at <= clock_timestamp() then
      raise exception 'room_expired';
    end if;
    if p_action = 'join' and room.guest is null and p_member <> room.host then
      update foto_duo.turn_rooms set guest = p_member, revision = revision + 1
        where id = room.id returning * into room;
    end if;
  end if;

  if p_member = room.host then
    slot_no := 1;
    own_count := room.host_count;
  elsif p_member = room.guest then
    slot_no := 2;
    own_count := room.guest_count;
  else
    raise exception 'room_full';
  end if;

  if p_action = 'photos' then
    select jsonb_object_agg(slot, jpeg) into images
      from foto_duo.turn_photos
      where room_id = room.id and shot = p_shot and (slot_no = 1 or room.host_count = 3);
    return coalesce(images, '{}'::jsonb);
  elsif p_action = 'save' then
    if slot_no = 2 and room.host_count < 3 then
      raise exception 'wait_turn';
    end if;
    if p_shot is null or p_shot < 1 or p_shot > 3 or p_shot > own_count + 1 then
      raise exception 'shot_changed';
    end if;
    if p_image is null or octet_length(p_image) > 240000
        or p_image !~ '^data:image/jpeg;base64,/9j/[A-Za-z0-9+/]*={0,2}$' then
      raise exception 'invalid_photo';
    end if;

    if p_shot = own_count + 1 then
      insert into foto_duo.turn_photos (room_id, shot, slot, jpeg)
        values (room.id, p_shot, slot_no, p_image);
      update foto_duo.turn_rooms set host_count = host_count + case when slot_no = 1 then 1 else 0 end,
        guest_count = guest_count + case when slot_no = 2 then 1 else 0 end, revision = revision + 1
        where id = room.id returning * into room;
    elsif not exists (select 1 from foto_duo.turn_photos
        where room_id = room.id and shot = p_shot and slot = slot_no and jpeg = p_image) then
      raise exception 'shot_changed';
    end if;
  elsif p_action not in ('state', 'join', 'create') then
    raise exception 'invalid_action';
  end if;

  return jsonb_build_object(
    'room', room.id, 'slot', slot_no, 'paired', room.guest is not null,
    'hostCount', room.host_count, 'guestCount', room.guest_count, 'revision', room.revision
  );
end;
$function$;

revoke all on function public.foto_duo_turn(text, uuid, uuid, int, text) from public;
grant execute on function public.foto_duo_turn(text, uuid, uuid, int, text) to anon, authenticated;

create extension if not exists pg_cron;
select cron.schedule('foto-duo-delete-expired-turn-rooms', '* * * * *',
  $$delete from foto_duo.turn_rooms where expires_at <= clock_timestamp()$$);

notify pgrst, 'reload schema';
commit;
