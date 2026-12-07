-- Modo quiosque ligável pelo painel. kiosk_enabled = desejado (painel); kiosk_active = informado pelo app
-- (NULL enquanto o aparelho roda uma versão do app que ainda não conhece a opção).
ALTER TABLE devices
  ADD COLUMN IF NOT EXISTS kiosk_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS kiosk_active boolean;
