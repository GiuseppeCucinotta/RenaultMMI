import { cn } from "@/lib/utils";

interface ContactAvatarProps {
  name: string;
  initials: string;
  size: "sm" | "md" | "lg";
}

const SIZES: Record<ContactAvatarProps["size"], string> = {
  sm: "size-10 text-sm",
  md: "size-14 text-lg",
  lg: "size-28 text-4xl",
};

/** Initials in an amber ring; a placeholder until contact photos exist. */
export function ContactAvatar({ name, initials, size }: ContactAvatarProps) {
  return (
    <span
      role="img"
      aria-label={name}
      className={cn(
        "flex shrink-0 select-none items-center justify-center rounded-full border border-warm-500/40 bg-warm-900 font-semibold tracking-wide text-warm-100",
        SIZES[size],
      )}
    >
      {initials}
    </span>
  );
}
