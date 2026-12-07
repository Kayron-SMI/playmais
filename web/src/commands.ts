import { Eye, Power, RefreshCw, RotateCcw, Server, Settings, Trash2, Unlink } from 'lucide-react';

export interface CommandDef {
  type: string;
  label: string;
  icon: typeof RefreshCw;
  /** Só administradores podem enviar. */
  admin?: boolean;
  danger?: boolean;
  /** Texto da confirmação (sem ele, o comando é enviado direto). */
  confirm?: string;
  /** Precisa do app como Device Owner no aparelho. */
  needsOwner?: boolean;
  /** Não aparece na grade de botões (tem botão/formulário próprio). */
  hidden?: boolean;
  /** Pode ser enviado para um grupo inteiro (espelha GROUP_COMMANDS do servidor). */
  group?: boolean;
}

export const COMMANDS: CommandDef[] = [
  { type: 'sync', label: 'Sincronizar agora', icon: RefreshCw, group: true },
  { type: 'reload', label: 'Reiniciar reprodução', icon: RotateCcw, group: true },
  { type: 'identify', label: 'Identificar na tela', icon: Eye, group: true },
  { type: 'restart_app', label: 'Reiniciar app', icon: Power, admin: true, group: true },
  { type: 'reboot', label: 'Reiniciar aparelho', icon: Power, admin: true, confirm: 'O TV Box será reiniciado.', needsOwner: true, group: true },
  {
    type: 'clear_cache',
    label: 'Limpar cache',
    icon: Trash2,
    admin: true,
    confirm: 'Todos os vídeos baixados serão apagados e baixados novamente.',
    group: true,
  },
  {
    type: 'unpair',
    label: 'Desvincular',
    icon: Unlink,
    admin: true,
    hidden: true,
    danger: true,
    confirm: 'O aparelho para de tocar e volta a exibir um código de pareamento (precisará ser aprovado de novo).',
  },
  { type: 'set_server_url', label: 'Migrar servidor', icon: Server, admin: true, hidden: true },
  {
    type: 'open_settings',
    label: 'Abrir configurações',
    icon: Settings,
    admin: true,
    confirm: 'Abre as configurações do Android na TV (para ajustar Wi-Fi, por exemplo). Pressione HOME no controle para voltar.',
    group: true,
  },
];

export const commandLabel = (type: string) => COMMANDS.find((c) => c.type === type)?.label ?? type;

export const COMMAND_STATUS: Record<string, string> = {
  pending: 'Na fila',
  sent: 'Enviado',
  done: 'Executado',
  failed: 'Falhou',
  expired: 'Expirado',
};
