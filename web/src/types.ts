export type Role = 'admin' | 'editor';

export interface Me {
  id: string;
  name: string;
  email: string;
  role: Role;
  mustChangePassword: boolean;
}

export interface Video {
  id: string;
  title: string;
  originalName: string;
  status: 'uploading' | 'processing' | 'ready' | 'failed';
  error: string | null;
  processingProgress: number;
  uploadSize: number;
  uploadReceived: number;
  sizeBytes: number | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  transcoded: boolean;
  hasThumbnail: boolean;
  createdAt: string;
  createdByName: string | null;
  playlistCount: number;
}

export interface Playlist {
  id: string;
  name: string;
  description: string;
  itemCount: number;
  totalDuration: number;
  totalBytes: number;
  groupCount: number;
  deviceCount: number;
  coverVideoId: string | null;
  updatedAt: string;
}

export interface PlaylistItem {
  id: string;
  videoId: string;
  title: string;
  status: string;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  hasThumbnail: boolean;
}

export interface PlaylistDetail extends Playlist {
  items: PlaylistItem[];
  groups: { id: string; name: string }[];
  devices: { id: string; name: string }[];
}

export interface Group {
  id: string;
  name: string;
  description: string;
  playlistId: string | null;
  playlistName: string | null;
  deviceCount: number;
  devices: { id: string; name: string; lastSeenAt: string | null; status: string }[];
}

export interface Device {
  id: string;
  name: string;
  status: 'pending' | 'approved';
  pairingCode: string | null;
  groupId: string | null;
  groupName: string | null;
  playlistId: string | null;
  playlistName: string | null;
  groupPlaylistId: string | null;
  groupPlaylistName: string | null;
  volume: number;
  mac: string | null;
  ip: string | null;
  localIp: string | null;
  model: string | null;
  manufacturer: string | null;
  androidVersion: string | null;
  sdkInt: number | null;
  appVersionCode: number | null;
  appVersionName: string | null;
  ramTotal: number | null;
  ramUsed: number | null;
  cpuUsage: number | null;
  cpuSource: string | null;
  cpuTemp: number | null;
  cpuCores: number | null;
  storageTotal: number | null;
  storageFree: number | null;
  cacheBytes: number | null;
  uptimeSec: number | null;
  screen: string | null;
  network: string | null;
  playerState: string | null;
  currentVideoId: string | null;
  currentVideoTitle: string | null;
  syncedHash: string | null;
  syncProgress: { done?: number; total?: number; bytes?: number; totalBytes?: number } | null;
  lastError: string | null;
  isDeviceOwner: boolean;
  kioskEnabled: boolean;
  /** O que o app confirmou ter aplicado; null = versão do app que não conhece a opção. */
  kioskActive: boolean | null;
  lastSeenAt: string | null;
  createdAt: string;
  online: boolean;
  realtime: boolean;
  commands?: DeviceCommand[];
}

export interface DeviceCommand {
  id: string;
  type: string;
  status: string;
  result: string | null;
  createdAt: string;
  doneAt: string | null;
  createdByName: string | null;
}

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  active: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}
