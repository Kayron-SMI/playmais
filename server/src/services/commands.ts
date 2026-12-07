import { z } from 'zod';
import { query } from '../db';
import { badRequest, forbidden } from '../lib/errors';
import { deviceHub } from './deviceHub';

export const COMMAND_TYPES = [
  'sync', // força sincronização
  'reload', // reinicia a reprodução
  'identify', // mostra o nome do aparelho na tela por alguns segundos
  'restart_app',
  'reboot', // requer app como "Device Owner"
  'clear_cache', // apaga vídeos baixados e baixa de novo
  'open_settings', // abre as configurações do Android (manutenção: Wi-Fi etc.)
  'set_server_url', // migra o aparelho para outro servidor
  'unpair', // desvincula: o aparelho volta para a tela de pareamento
] as const;
export type CommandType = (typeof COMMAND_TYPES)[number];

const EDITOR_COMMANDS = new Set<CommandType>(['sync', 'reload', 'identify']);
/** Migrar e desvincular um grupo inteiro de uma vez é arriscado demais: só aparelho por aparelho. */
const GROUP_COMMANDS = new Set<CommandType>(['sync', 'reload', 'identify', 'restart_app', 'reboot', 'clear_cache', 'open_settings']);

export const commandBody = z.object({
  type: z.enum(COMMAND_TYPES),
  payload: z.object({ url: z.string().url().max(300).optional() }).strict().optional().default({}),
});
export type CommandBody = z.infer<typeof commandBody>;

export function assertCommandAllowed(b: CommandBody, role: string, scope: 'device' | 'group') {
  if (scope === 'group' && !GROUP_COMMANDS.has(b.type)) throw badRequest('Este comando só pode ser enviado aparelho por aparelho');
  if (role !== 'admin' && !EDITOR_COMMANDS.has(b.type)) throw forbidden('Apenas administradores podem enviar este comando');
  if (b.type === 'set_server_url' && (!b.payload.url || !/^https?:\/\//i.test(b.payload.url))) {
    throw badRequest('Informe a URL do novo servidor (http/https)');
  }
}

/** Enfileira o comando para cada aparelho e avisa os conectados em tempo real. */
export async function queueCommand(deviceIds: string[], b: CommandBody, userId: string) {
  if (!deviceIds.length) return [];
  // Comandos idênticos ainda pendentes são substituídos (evita fila acumulada de reboots, por exemplo).
  await query(
    `UPDATE device_commands SET status = 'expired'
      WHERE device_id = ANY($1::uuid[]) AND type = $2 AND status IN ('pending', 'sent')`,
    [deviceIds, b.type],
  );
  const rows = await query<{ id: string; deviceId: string; type: string; status: string; createdAt: string }>(
    `INSERT INTO device_commands (device_id, type, payload, created_by)
     SELECT d, $2, $3, $4 FROM unnest($1::uuid[]) AS d
     RETURNING id, device_id AS "deviceId", type, status, created_at AS "createdAt"`,
    [deviceIds, b.type, JSON.stringify(b.payload), userId],
  );
  deviceHub.notify(deviceIds, 'command');
  return rows;
}
