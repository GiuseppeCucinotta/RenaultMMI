import phoneImage from "@/assets/phone.webp";
import { ModelStage } from "@/components/wireframe/ModelStage";
import { cn } from "@/lib/utils";

interface BluetoothArtworkProps {
  className?: string;
  alt: string;
}

/**
 * The hero phone of the connect screen: the wireframe model, idling, in the box the design's render
 * used to fill (same proportions, so the layout around it is unchanged).
 *
 * The old render stays as the fallback for a browser that cannot draw the model.
 */
export function BluetoothArtwork({ className, alt }: BluetoothArtworkProps) {
  return (
    <div className={cn("relative flex aspect-[381/460] items-center justify-center", className)}>
      <ModelStage
        model="phone"
        label={alt}
        className="h-full w-full"
        fallback={
          <img
            src={phoneImage}
            alt={alt}
            draggable={false}
            className="relative h-full w-auto max-w-none -scale-x-100 select-none object-contain mix-blend-screen drop-shadow-[0_0_34px_rgba(245,158,11,0.45)]"
          />
        }
      />
    </div>
  );
}
