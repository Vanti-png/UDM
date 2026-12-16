import { open } from '@tauri-apps/plugin-dialog';
import { AnimatePresence, motion } from 'motion/react';
import { Check } from 'lucide-react';
import { useState } from 'react';

import { Logo } from '@/components/layout/Logo';
import { AccentPicker } from '@/components/settings/AccentPicker';
import { InstallProgress } from '@/components/settings/ToolCard';
import { Button } from '@/components/ui/Button';
import { Dropdown } from '@/components/ui/Dropdown';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { ListGroup } from '@/components/ui/ListGroup';
import { Segmented } from '@/components/ui/Segmented';
import { SettingRow, ToggleRow } from '@/components/ui/SettingRow';
import { Spinner } from '@/components/ui/Spinner';
import { LANGUAGES, useTranslation } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { cn } from '@/lib/cn';
import { decodeQuality, encodeQuality } from '@/lib/downloadOptions';
import { truncateMiddle } from '@/lib/format';
import { FADE } from '@/lib/motion';
import { IS_MOBILE } from '@/lib/platform';
import { useSettingsStore } from '@/stores/useSettingsStore';
import { useToolsStore } from '@/stores/useToolsStore';
import type { DownloadMode, LanguageCode, Settings, ThemePreference, ToolKind } from '@/types';

type UpdateFn = (patch: Partial<Settings>) => Promise<void>;

const STEPS = ['look', 'tools', 'preferences'] as const;

/** What each step is called, said over its rows. */
const HEADINGS = {
  look: { title: 'welcome.title', body: 'welcome.subtitle' },
  // FFmpeg comes inside the phone app, so there is the one tool left.
  tools: IS_MOBILE
    ? { title: 'wizard.toolsTitleMobile', body: 'wizard.toolsBodyMobile' }
    : { title: 'wizard.toolsTitle', body: 'wizard.toolsBody' },
  preferences: { title: 'wizard.preferencesTitle', body: 'wizard.preferencesBody' },
} as const satisfies Record<(typeof STEPS)[number], { title: TranslationKey; body: TranslationKey }>;

const ALL_TOOLS = [
  { id: 'engine', title: 'settings.engine', hint: 'wizard.engineHint' },
  { id: 'ffmpeg', title: 'settings.ffmpeg', hint: 'wizard.ffmpegHint' },
] as const satisfies readonly { id: ToolKind; title: TranslationKey; hint: TranslationKey }[];

const TOOLS = ALL_TOOLS.filter(({ id }) => !IS_MOBILE || id === 'engine');

/**
 * The first launch: how the app looks, the two tools it works with, and the
 * few preferences worth asking about before the first download.
 *
 * Every choice is an ordinary setting, saved as it is made, so leaving half
 * way loses nothing and all of it can be changed in Settings. An install
 * belongs to the app rather than to its step: moving on leaves it running.
 */
export function SetupWizard({ settings, onFinish }: { settings: Settings; onFinish: () => void }) {
  const { t } = useTranslation();
  const update = useSettingsStore((state) => state.update);
  const [index, setIndex] = useState(0);
  const step = STEPS[index]!;
  const last = index === STEPS.length - 1;

  const { missing, installing, failed, checking, installAll } = useMissingTools();
  // The step's own button does what the step is for until there is nothing
  // left to do, or it is already being done.
  const offerInstall = step === 'tools' && missing.length > 0 && !installing && !checking;

  const next = () => (last ? onFinish() : setIndex(index + 1));

  return (
    <div className={cn('fixed inset-0 z-[700] flex overflow-y-auto bg-bg', IS_MOBILE ? 'px-4 py-6' : 'p-8')}>
      {/* Centred by its margins rather than by the container, so that on a
          short screen the top stays reachable instead of being cut off. */}
      <div className="m-auto w-full max-w-[520px]">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={step} variants={FADE} initial="initial" animate="animate" exit="exit">
            <header className="text-center">
              {step === 'look' && <Logo size={56} className="mx-auto mb-6" />}
              <h1 className="text-balance text-[24px] font-semibold leading-[1.2] tracking-[-0.022em] text-fg">
                {t(HEADINGS[step].title)}
              </h1>
              <p className="mt-2 text-balance text-[14px] leading-relaxed text-fg-muted">
                {t(HEADINGS[step].body)}
              </p>
            </header>

            <div className="mt-7">
              {step === 'look' && <LookStep settings={settings} update={update} />}
              {step === 'tools' && <ToolsStep checking={checking} failed={failed} />}
              {step === 'preferences' && <PreferencesStep settings={settings} update={update} />}
            </div>
          </motion.div>
        </AnimatePresence>

        <footer className="mt-7 flex items-center gap-2">
          <ol className="flex gap-1.5" aria-label={t('wizard.progress', { n: index + 1, count: STEPS.length })}>
            {STEPS.map((id, position) => (
              <li
                key={id}
                aria-current={position === index ? 'step' : undefined}
                className={cn(
                  'h-1.5 rounded-full transition-all duration-200 ease-out-quint',
                  position === index ? 'w-5 bg-accent' : 'w-1.5 bg-fill-active',
                )}
              />
            ))}
          </ol>
          <div className="ml-auto flex items-center gap-2">
            {index > 0 && (
              <Button variant="ghost" onClick={() => setIndex(index - 1)}>
                {t('wizard.back')}
              </Button>
            )}
            {index === 0 && (
              <Button variant="ghost" onClick={onFinish}>
                {t('wizard.skip')}
              </Button>
            )}
            {offerInstall && (
              <Button variant="secondary" onClick={next}>
                {t('wizard.later')}
              </Button>
            )}
            <Button variant="primary" onClick={offerInstall ? installAll : next}>
              {t(offerInstall ? 'wizard.install' : last ? 'welcome.getStarted' : 'wizard.next')}
            </Button>
          </div>
        </footer>
      </div>
    </div>
  );
}

/** What is not there yet, and one press that brings all of it. */
function useMissingTools() {
  const tools = useToolsStore((state) => state.tools);
  const checking = useToolsStore((state) => state.checking);
  const running = useToolsStore((state) => state.installing);
  const install = useToolsStore((state) => state.install);
  const [failed, setFailed] = useState<Partial<Record<ToolKind, string>>>({});

  const missing = TOOLS.filter(({ id }) => !tools?.[id].available).map(({ id }) => id);
  const installing = missing.some((id) => running[id] !== undefined);

  const installAll = () => {
    setFailed({});
    // Together: they come from different places, and neither needs the other.
    for (const id of missing) {
      void install(id).then((ok) => {
        if (ok) return;
        const reason = useToolsStore.getState().error ?? '';
        setFailed((current) => ({ ...current, [id]: reason }));
      });
    }
  };

  return { missing, installing, failed, checking, installAll };
}

function LookStep({ settings, update }: { settings: Settings; update: UpdateFn }) {
  const { t } = useTranslation();
  return (
    <ListGroup>
      <SettingRow
        title={t('settings.language')}
        control={
          <div className="w-[180px]">
            <Dropdown
              value={settings.language}
              options={LANGUAGES.map((entry) => ({ value: entry.code, label: entry.label }))}
              onChange={(language) => void update({ language: language as LanguageCode })}
            />
          </div>
        }
      />
      <SettingRow
        title={t('settings.theme')}
        control={
          <div className="w-[240px]">
            <Segmented
              value={settings.theme}
              options={[
                { value: 'system', label: t('settings.themeSystem') },
                { value: 'light', label: t('settings.themeLight') },
                { value: 'dark', label: t('settings.themeDark') },
              ]}
              onChange={(theme) => void update({ theme: theme as ThemePreference })}
              size="sm"
            />
          </div>
        }
      />
      <SettingRow
        title={t('settings.accent')}
        control={<AccentPicker value={settings.accent} onChange={(accent) => void update({ accent })} />}
      />
    </ListGroup>
  );
}

function ToolsStep({
  checking,
  failed,
}: {
  checking: boolean;
  failed: Partial<Record<ToolKind, string>>;
}) {
  const { t } = useTranslation();
  const tools = useToolsStore((state) => state.tools);
  const running = useToolsStore((state) => state.installing);

  return (
    <ListGroup>
      {TOOLS.map(({ id, title, hint }) => {
        const progress = running[id];
        const ready = tools?.[id].available ?? false;
        const problem = failed[id];
        return (
          <div key={id} className="px-4 py-3.5">
            <div className="flex items-center justify-between gap-3 text-[13.5px] text-fg">
              {t(title)}
              <span className="flex items-center gap-1.5 text-[12.5px] text-fg-muted">
                {checking ? (
                  <Spinner size={13} />
                ) : ready ? (
                  <>
                    <Check size={14} aria-hidden="true" className="text-success" />
                    {t('wizard.ready')}
                  </>
                ) : (
                  !progress && t('settings.toolMissing')
                )}
              </span>
            </div>
            <p className="mt-0.5 text-[12.5px] leading-relaxed text-fg-muted">{t(hint)}</p>
            {progress && <InstallProgress progress={progress} className="mt-3" />}
            {problem !== undefined && !progress && !ready && (
              <InlineNotice tone="error" className="mt-2.5">
                {`${t('settings.toolInstallFailed')}. ${problem}`}
              </InlineNotice>
            )}
          </div>
        );
      })}
    </ListGroup>
  );
}

function PreferencesStep({ settings, update }: { settings: Settings; update: UpdateFn }) {
  const { t } = useTranslation();

  const pickFolder = async () => {
    const selected = await open({
      directory: true,
      multiple: false,
      defaultPath: settings.downloadDir,
    });
    if (typeof selected === 'string') void update({ downloadDir: selected });
  };

  return (
    <div className="flex flex-col gap-4">
      <ListGroup>
        {/* Android has no folder picker that yields a writable path. */}
        {!IS_MOBILE && (
          <SettingRow
            title={t('settings.downloadDir')}
            description={<span title={settings.downloadDir}>{truncateMiddle(settings.downloadDir, 46)}</span>}
            control={
              <Button size="sm" variant="secondary" onClick={() => void pickFolder()}>
                {t('settings.browse')}
              </Button>
            }
          />
        )}
        <SettingRow
          title={t('settings.defaultMode')}
          control={
            <div className="w-[200px]">
              <Segmented
                value={settings.defaultMode}
                options={[
                  { value: 'video', label: t('options.modeVideo') },
                  { value: 'audio', label: t('options.modeAudio') },
                ]}
                onChange={(mode) => void update({ defaultMode: mode as DownloadMode })}
                size="sm"
              />
            </div>
          }
        />
        <SettingRow
          title={t('settings.defaultQuality')}
          control={
            <div className="w-[200px]">
              <Dropdown
                value={encodeQuality(settings.defaultQuality)}
                options={[
                  { value: 'best', label: t('options.qualityBest') },
                  { value: 'h:2160', label: '2160p' },
                  { value: 'h:1440', label: '1440p' },
                  { value: 'h:1080', label: '1080p' },
                  { value: 'h:720', label: '720p' },
                  { value: 'h:480', label: '480p' },
                ]}
                onChange={(key) => void update({ defaultQuality: decodeQuality(key) })}
              />
            </div>
          }
        />
      </ListGroup>

      <ListGroup>
        {!IS_MOBILE && (
          <>
            <ToggleRow
              title={t('settings.clipboard')}
              checked={settings.clipboardMonitoring}
              onChange={(value) => void update({ clipboardMonitoring: value })}
            />
            <ToggleRow
              title={t('settings.handleTorrentLinks')}
              checked={settings.handleTorrentLinks}
              onChange={(value) => void update({ handleTorrentLinks: value })}
            />
            <ToggleRow
              title={t('settings.startWithWindows')}
              checked={settings.startWithWindows}
              onChange={(value) => void update({ startWithWindows: value })}
            />
            <ToggleRow
              title={t('settings.closeToTray')}
              checked={settings.closeToTray}
              onChange={(value) => void update({ closeToTray: value })}
            />
          </>
        )}
        <ToggleRow
          title={t('settings.notifications')}
          checked={settings.notificationsEnabled}
          onChange={(value) => void update({ notificationsEnabled: value })}
        />
      </ListGroup>
    </div>
  );
}
