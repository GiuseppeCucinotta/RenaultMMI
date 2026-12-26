import { AudioAdvancedSubpage } from "./AudioAdvancedSubpage";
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
