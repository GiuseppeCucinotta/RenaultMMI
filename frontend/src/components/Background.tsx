import { useContext } from "react";
import bgImage from "@/assets/bg.svg";
import { SettingsContext } from "@/context/settings";
import { cn } from "@/lib/utils";

export function Background() {
  const settings = useContext(SettingsContext);
  const ambientGlow = settings?.values.display?.ambientGlow;
  const glowOpacity =
    ambientGlow === "off"
      ? "opacity-0"
      : ambientGlow === "low"
        ? "opacity-35"
        : "opacity-80";

  return (
    <div className="fixed inset-0 -z-10 w-full h-full bg-[#050505] overflow-hidden">
      <img
        src={bgImage}
        alt="Background"
        className={cn(
          "absolute w-full h-full object-cover transition-opacity duration-300",
          glowOpacity,
        )}
      />
    </div>
  );
}
