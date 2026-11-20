import { cn } from "@/lib/utils";
import { useI18n, type TranslationKey } from "@/i18n";
import type { NavId } from "@/types/navigation";
import { NAV_ORDER } from "@/constants/navigation";

import homeIcon from "@/assets/icons/views/home.svg";
import phoneIcon from "@/assets/icons/views/smartphone.svg";
import mediaIcon from "@/assets/icons/views/music.svg";

interface NavbarProps {
  className?: string;
  activeId: NavId;
  onNavigate: (id: NavId) => void;
}

/**
 * Chrome for the ids in `NAV_ORDER`. It is a partial record on purpose: the
 * full-screen apps (`settings`, both trip apps) are not in the rail.
 */
const railItemById: Partial<Record<NavId, { icon: string; labelKey: TranslationKey }>> = {
  home: { icon: homeIcon, labelKey: "nav.home" },
  phone: { icon: phoneIcon, labelKey: "nav.phone" },
  media: { icon: mediaIcon, labelKey: "nav.media" },
};

export function Navbar({ className, activeId, onNavigate }: NavbarProps) {
  const { t } = useI18n();

  return (
    <nav
      className={cn(
        "flex flex-col items-center justify-center w-24 h-auto",
        "rounded-full border border-white/10",
        "bg-[#09090B]/20 backdrop-blur-sm",
        className
      )}
    >
      <div className="flex flex-col gap-15 w-full items-center">
        {NAV_ORDER.map((id) => {
          const item = railItemById[id];
          if (!item) return null;
          const isActive = activeId === id;

          return (
            <button
              key={id}
              onClick={() => onNavigate(id)}
              className={cn(
                "relative group flex items-center justify-center w-16 h-14 transition-all duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80 focus-visible:ring-offset-2 focus-visible:ring-offset-black/60 rounded-full",
              )}
            >

              {isActive && (
                <div className="absolute inset-0 bg-amber-500/20 blur-xl rounded-full opacity-50" />
              )}

              <img
                src={item.icon}
                alt={t(item.labelKey)}
                className={cn(
                  "relative  z-10 transition-all duration-300 w-12 h-12 object-contain",
                  isActive ? "scale-110 drop-shadow-[0_0_8px_rgba(245,158,11,0.5)]" : "opacity-50"
                )}
              />
            </button>
          );
        })}
      </div>
    </nav>
  );
}
