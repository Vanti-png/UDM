import { Check, Pipette } from 'lucide-react';

import { Tooltip } from '@/components/ui/Tooltip';
import { useDebouncedChange } from '@/hooks/useDebouncedChange';
import { useTranslation } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { ACCENT_PRESETS, accentTokens } from '@/lib/accent';
import { cn } from '@/lib/cn';

const SWATCH =
  'pressable-sm relative flex size-7 shrink-0 items-center justify-center rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.12)]';

/**
 * The accent colour: the ready-made ones, the logo's first, and the system's
 * own colour dialog for any other.
 */
export function AccentPicker({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  const { t } = useTranslation();
  const [shown, setShown] = useDebouncedChange(value, onChange, 120);
  const picked = shown.toLowerCase();
  const isPreset = ACCENT_PRESETS.some((preset) => preset.color === picked);
  const onFill = (color: string) => accentTokens(color, true)['--accent-fg'];

  return (
    <div role="radiogroup" aria-label={t('settings.accent')} className="flex flex-wrap items-center gap-2">
      {ACCENT_PRESETS.map((preset) => {
        const selected = preset.color === picked;
        const label = t(`accent.${preset.id}` as TranslationKey);
        return (
          <Tooltip key={preset.id} label={label}>
            <button
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={label}
              onClick={() => onChange(preset.color)}
              className={SWATCH}
              style={{ background: preset.color }}
            >
              {selected && <Check size={14} strokeWidth={3} style={{ color: onFill(preset.color) }} />}
            </button>
          </Tooltip>
        );
      })}

      <Tooltip label={t('accent.custom')}>
        <label
          className={cn(SWATCH, 'focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent', isPreset && 'bg-fill text-fg-muted')}
          style={isPreset ? undefined : { background: picked, color: onFill(picked) }}
        >
          {isPreset ? <Pipette size={14} /> : <Check size={14} strokeWidth={3} />}
          {/* Dragging in the colour dialog reports every colour it passes over;
              the last of them is the one worth saving. */}
          <input
            type="color"
            value={picked}
            aria-label={t('accent.custom')}
            onChange={(event) => setShown(event.target.value)}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
          />
        </label>
      </Tooltip>
    </div>
  );
}
