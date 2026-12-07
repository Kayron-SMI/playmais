-- Play+ — esquema inicial

CREATE TABLE users (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                  text NOT NULL,
  email                 text NOT NULL,
  password_hash         text NOT NULL,
  role                  text NOT NULL CHECK (role IN ('admin', 'editor')),
  active                boolean NOT NULL DEFAULT true,
  must_change_password  boolean NOT NULL DEFAULT false,
  failed_logins         integer NOT NULL DEFAULT 0,
  locked_until          timestamptz,
  last_login_at         timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email));

CREATE TABLE sessions (
  token_hash    text PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  ip            text,
  user_agent    text
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

CREATE TABLE videos (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title                text NOT NULL,
  original_name        text NOT NULL,
  status               text NOT NULL CHECK (status IN ('uploading', 'processing', 'ready', 'failed')),
  error                text,
  processing_progress  real NOT NULL DEFAULT 0,
  upload_size          bigint NOT NULL,
  upload_received      bigint NOT NULL DEFAULT 0,
  size_bytes           bigint,
  sha256               text,
  duration_sec         real,
  width                integer,
  height               integer,
  video_codec          text,
  transcoded           boolean NOT NULL DEFAULT false,
  has_thumbnail        boolean NOT NULL DEFAULT false,
  created_by           uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX videos_status_idx ON videos (status);
CREATE INDEX videos_created_idx ON videos (created_at DESC);

CREATE TABLE playlists (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL,
  description  text NOT NULL DEFAULT '',
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE playlist_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  playlist_id  uuid NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  video_id     uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  position     integer NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX playlist_items_playlist_idx ON playlist_items (playlist_id, position);
CREATE INDEX playlist_items_video_idx ON playlist_items (video_id);

CREATE TABLE device_groups (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL,
  description  text NOT NULL DEFAULT '',
  playlist_id  uuid REFERENCES playlists(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX device_groups_name_uq ON device_groups (lower(name));

CREATE TABLE devices (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name               text NOT NULL,
  hardware_id        text NOT NULL,
  token_hash         text NOT NULL,
  status             text NOT NULL CHECK (status IN ('pending', 'approved')),
  pairing_code       text,
  group_id           uuid REFERENCES device_groups(id) ON DELETE SET NULL,
  playlist_id        uuid REFERENCES playlists(id) ON DELETE SET NULL,
  volume             integer NOT NULL DEFAULT 100 CHECK (volume BETWEEN 0 AND 100),
  mac                text,
  ip                 text,
  local_ip           text,
  model              text,
  manufacturer       text,
  android_version    text,
  sdk_int            integer,
  app_version_code   integer,
  app_version_name   text,
  ram_total          bigint,
  ram_used           bigint,
  cpu_usage          real,
  cpu_source         text,
  cpu_temp           real,
  cpu_cores          integer,
  storage_total      bigint,
  storage_free       bigint,
  cache_bytes        bigint,
  uptime_sec         bigint,
  screen             text,
  network            text,
  player_state       text,
  current_video_id   uuid REFERENCES videos(id) ON DELETE SET NULL,
  synced_hash        text,
  sync_progress      jsonb,
  last_error         text,
  is_device_owner    boolean NOT NULL DEFAULT false,
  last_seen_at       timestamptz,
  approved_at        timestamptz,
  approved_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX devices_hardware_uq ON devices (hardware_id);
CREATE UNIQUE INDEX devices_token_uq ON devices (token_hash);
CREATE UNIQUE INDEX devices_pairing_uq ON devices (pairing_code) WHERE pairing_code IS NOT NULL;
CREATE INDEX devices_group_idx ON devices (group_id);
CREATE INDEX devices_playlist_idx ON devices (playlist_id);

CREATE TABLE device_commands (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id   uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  type        text NOT NULL,
  payload     jsonb NOT NULL DEFAULT '{}'::jsonb,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'done', 'failed', 'expired')),
  result      text,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz,
  done_at     timestamptz
);
CREATE INDEX device_commands_device_idx ON device_commands (device_id, status);

CREATE TABLE app_releases (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_code  integer NOT NULL UNIQUE CHECK (version_code > 0),
  version_name  text NOT NULL,
  notes         text NOT NULL DEFAULT '',
  size_bytes    bigint NOT NULL,
  sha256        text NOT NULL,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_logs (
  id          bigserial PRIMARY KEY,
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  user_name   text,
  action      text NOT NULL,
  entity      text,
  entity_id   text,
  details     jsonb,
  ip          text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_created_idx ON audit_logs (created_at DESC);
