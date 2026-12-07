import { LOGO_LAYERS, LOGO_VIEWBOX } from './logoPaths';

const clamp = (v: number) => Math.max(0, Math.min(1, v));

/**
 * O logo "se desenhando" conforme o progresso:
 *  - 0% → 85%: os contornos de cada camada são traçados (em sequência, de trás para frente);
 *  - 55% → 100%: as cores vão preenchendo, terminando no "i" amarelo.
 * Modo "indeterminate": traço contínuo em loop (usado enquanto o servidor otimiza o vídeo).
 */
export function LogoDraw({
  progress = 0,
  mode = 'determinate',
  size = 120,
}: {
  progress?: number;
  mode?: 'determinate' | 'indeterminate' | 'done' | 'error';
  size?: number;
}) {
  const p = mode === 'done' ? 1 : clamp(progress);
  const n = LOGO_LAYERS.length;
  return (
    <svg
      viewBox={LOGO_VIEWBOX}
      width={size}
      height={size}
      className={`logo-draw logo-draw-${mode}`}
      role="img"
      aria-label={mode === 'indeterminate' ? 'Processando' : `Progresso ${Math.round(p * 100)}%`}
    >
      {LOGO_LAYERS.map((layer, i) => {
        const start = i * 0.1;
        const end = 0.6 + i * 0.06;
        const draw = mode === 'indeterminate' ? 1 : clamp((p - start) / (end - start));
        const fill = mode === 'indeterminate' ? 0.18 : clamp((p - (0.55 + (i * 0.3) / n)) / 0.18);
        return (
          <path
            key={layer.id}
            className={`logo-layer logo-layer-${i}`}
            d={layer.d}
            pathLength={1}
            fill={layer.fill}
            fillOpacity={fill}
            fillRule="evenodd"
            stroke={layer.stroke}
            strokeWidth={1.6}
            strokeLinejoin="round"
            strokeLinecap="round"
            strokeDasharray="1 1"
            strokeDashoffset={1 - draw}
            style={mode === 'indeterminate' ? { animationDelay: `${i * 0.18}s` } : undefined}
          />
        );
      })}
    </svg>
  );
}

/** Logo estático (preenchido). */
export function Logo({ size = 36 }: { size?: number }) {
  return (
    <svg viewBox={LOGO_VIEWBOX} width={size} height={size} aria-hidden>
      {LOGO_LAYERS.map((l) => (
        <path key={l.id} d={l.d} fill={l.fill} fillRule="evenodd" />
      ))}
    </svg>
  );
}
