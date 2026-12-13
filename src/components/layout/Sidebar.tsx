import { motion } from 'motion/react';
import {
  Download,
  House,
  Info,
  Film,
  PanelLeft,
  Repeat,
  Settings as SettingsIcon,
  type LucideIcon,
} from 'lucide-react';

import { Tooltip } from '@/components/ui/Tooltip';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/cn';
import { SPRING } from '@/lib/motion';
import type { TranslationKey } from '@/i18n';
import { Logo } from './Logo';

export type Route = 'home' | 'downloads' | 'convert' | 'editor' | 'settings' | 'about';

interface NavEntry {
  route: Route;
  label: TranslationKey;
  icon: LucideIcon;
}

const PRIMARY: NavEntry[] = [
  { route: 'home', label: 'nav.home', icon: House },
  { route: 'downloads', label: 'nav.downloads', icon: Download },
  { route: 'convert', label: 'nav.convert', icon: Repeat },
  { route: 'editor', label: 'nav.editor', icon: Film },
];

const SECONDARY: NavEntry[] = [
  { route: 'about', label: 'nav.about', icon: Info },
  { route: 'settings', label: 'nav.settings', icon: SettingsIcon },
];

interface SidebarProps {
  route: Route;
  onNavigate: (route: Route) => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  activeCount: number;
  convertingCount: number;
}

export function Sidebar({
  route,
  onNavigate,
  collapsed,
  onToggleCollapsed,
  activeCount,
  convertingCount,
}: SidebarProps) {
  const { t } = useTranslation();

  return (
    <nav
      aria-label={t('app.name')}
      className={cn(
        'relative z-20 flex shrink-0 flex-col border-r border-[var(--border)] bg-surface-sunken',
        'transition-[width] duration-350 ease-out-quint',
        collapsed ? 'w-[57px]' : 'w-[292px]',
      )}
    >
      {/* Padded, and the rail sized, so the mark stands over the column of icons
          beneath it and neither moves sideways when the sidebar collapses. */}
      {collapsed ? (
        // There is no room beside the mark for the button that opens the
        // sidebar again, so the mark is that button, and shows it on hover.
        <div className="flex h-[52px] items-center justify-center">
          <Tooltip label={t('nav.expand')} side="right">
            <button
              type="button"
              onClick={onToggleCollapsed}
              aria-label={t('nav.expand')}
              aria-expanded={false}
              className="pressable-sm group/expand relative flex size-[34px] items-center justify-center rounded-[8px] text-fg-muted hover:bg-fill"
            >
              <Logo
                size={22}
                className="transition-opacity duration-150 ease-out-quint group-hover/expand:opacity-0 group-focus-visible/expand:opacity-0"
              />
              <PanelLeft
                size={16}
                className="absolute opacity-0 transition-opacity duration-150 ease-out-quint group-hover/expand:opacity-100 group-focus-visible/expand:opacity-100"
              />
            </button>
          </Tooltip>
        </div>
      ) : (
        <div className="flex h-[52px] items-center gap-2.5 overflow-hidden pl-[17px] pr-4">
          <Logo size={22} className="shrink-0" />
          {/* The name is English whatever language the interface is in, and says
              so, so that it is read out -- and cased -- as English. */}
          <span lang="en" className="whitespace-nowrap text-[13px] font-semibold text-fg">
            {t('app.name')}
          </span>
          <Tooltip label={t('nav.collapse')} side="right">
            <button
              type="button"
              onClick={onToggleCollapsed}
              aria-label={t('nav.collapse')}
              aria-expanded
              className="pressable-sm ml-auto flex size-7 shrink-0 items-center justify-center rounded-[8px] text-fg-faint hover:bg-fill hover:text-fg-muted"
            >
              <PanelLeft size={16} />
            </button>
          </Tooltip>
        </div>
      )}

      <div className="flex flex-1 flex-col gap-0.5 px-2.5 pt-1">
        {PRIMARY.map((entry) => (
          <NavButton
            key={entry.route}
            entry={entry}
            active={route === entry.route}
            collapsed={collapsed}
            badge={badgeFor(entry.route, activeCount, convertingCount)}
            onClick={() => onNavigate(entry.route)}
          />
        ))}
      </div>

      {/* The app's own pages sit at the foot of the list, apart from the places
          where work happens; the distance does what a rule would. */}
      <div className="flex flex-col gap-0.5 px-2.5 pb-2.5">
        {SECONDARY.map((entry) => (
          <NavButton
            key={entry.route}
            entry={entry}
            active={route === entry.route}
            collapsed={collapsed}
            badge={0}
            onClick={() => onNavigate(entry.route)}
          />
        ))}
      </div>
    </nav>
  );
}

/** Only the two screens that do background work carry a count. */
export function badgeFor(route: Route, downloading: number, converting: number): number {
  if (route === 'downloads') return downloading;
  if (route === 'convert') return converting;
  return 0;
}

function NavButton({
  entry,
  active,
  collapsed,
  badge,
  onClick,
}: {
  entry: NavEntry;
  active: boolean;
  collapsed: boolean;
  badge: number;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  const Icon = entry.icon;
  const label = t(entry.label);

  const button = (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'relative flex h-[34px] items-center gap-2.5 rounded-[8px] px-2.5 text-[13px] font-medium',
        'transition-colors duration-150 ease-out-quint',
        collapsed && 'justify-center px-0',
        active ? 'text-fg' : 'text-fg-muted hover:bg-fill hover:text-fg',
      )}
    >
      {active && (
        <motion.span
          // One shared element slides between items, so switching pages reads
          // as the selection moving rather than two highlights crossfading.
          layoutId="sidebar-active"
          transition={SPRING.glide}
          className="absolute inset-0 rounded-[8px] bg-fill-active"
        />
      )}
      <Icon size={16} className={cn('relative z-10 shrink-0', active && 'text-accent')} />
      {!collapsed && <span className="relative z-10 truncate">{label}</span>}

      {badge > 0 &&
        (collapsed ? (
          // The rail has no room for a figure, so it only says there is one;
          // a screen reader still gets the figure.
          <span className="absolute right-[7px] top-[6px] z-10 size-[7px] rounded-full bg-accent">
            <span className="sr-only">{badge}</span>
          </span>
        ) : (
          <span className="tabular relative z-10 ml-auto min-w-5 rounded-full bg-fill-hover px-1.5 text-center text-[12px] font-medium leading-5 text-fg">
            {badge > 99 ? '99+' : badge}
          </span>
        ))}
    </button>
  );

  return collapsed ? (
    <Tooltip label={label} side="right">
      {button}
    </Tooltip>
  ) : (
    button
  );
}
