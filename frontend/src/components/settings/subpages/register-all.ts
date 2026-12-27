import { AudioAdvancedSubpage } from "./AudioAdvancedSubpage";
import { ParkingSoundSubpage } from "./ParkingSoundSubpage";
import { registerSettingsSubpage } from "./registry";
import { SystemInfoSubpage } from "./SystemInfoSubpage";
import { SystemUpdatesSubpage } from "./SystemUpdatesSubpage";
import { SystemWifiSubpage } from "./SystemWifiSubpage";

registerSettingsSubpage({
  id: "system-info",
  layout: "wide",
  Component: SystemInfoSubpage,
});

registerSettingsSubpage({
  id: "system-updates",
  layout: "wide",
  Component: SystemUpdatesSubpage,
});

registerSettingsSubpage({
  id: "system-wifi",
  layout: "wide",
  Component: SystemWifiSubpage,
});

registerSettingsSubpage({
  id: "audio-dsp",
  layout: "wide",
  customHeader: true,
  Component: AudioAdvancedSubpage,
});

registerSettingsSubpage({
  id: "parking-sound",
  layout: "wide",
  customHeader: true,
  Component: ParkingSoundSubpage,
});
