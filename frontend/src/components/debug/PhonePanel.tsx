import { useState } from "react";
import { Mic, Phone } from "lucide-react";
import { useBluetoothContext } from "@/context/bluetooth";
import { useI18n } from "@/i18n";
import { BluetoothRequestError, devTelephony, getBluetoothEndpoint } from "@/services/bluetooth";

type DevAction = "incoming" | "waiting" | "remote-answer" | "remote-hangup";

const BUTTON =
  "rounded-lg border border-white/10 bg-white/5 px-4 py-2 text-sm text-warm-100 transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80 disabled:opacity-40";
const INPUT =
  "min-w-0 flex-1 rounded-lg border border-white/10 bg-white/5 px-3 py-2 font-mono text-sm text-warm-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80";

/**
 * The phone's side of a call, for development (design §6.8). Against the
 * service it drives `POST /api/dev/telephony`, so the main window sees the call
 * over SSE; in browser mock mode it drives this window's mock state. The voice
 * assistant button is the same entry point the steering-wheel button will use.
 */
export function PhonePanel() {
  const { t } = useI18n();
  const {
    mode,
    state,
    activateVoiceAssistant,
    simulateIncomingCall,
    simulateRemoteAnswer,
    simulateRemoteHangup,
  } = useBluetoothContext();
  const [number, setNumber] = useState("+39 333 555 0101");
  const [name, setName] = useState("Mario Rossi");
  const [voiceResult, setVoiceResult] = useState<string | null>(null);
  const [devError, setDevError] = useState<string | null>(null);

  const calls = state.calls.calls;
  const ready = mode !== "loading";
  const hasCall = calls.length > 0;
  const outgoing = calls.find((call) => call.state === "dialing" || call.state === "alerting") ?? null;

  const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

  const pressVoiceAssistant = async () => {
    try {
      const result = await activateVoiceAssistant();
      setVoiceResult(
        result === "ok"
          ? t("debug.phone.voiceOk")
          : result === "no-phone"
            ? t("debug.phone.voiceNoPhone")
            : t("debug.phone.voiceUnsupported"),
      );
    } catch (error) {
      setVoiceResult(t("debug.phone.failed", { reason: describe(error) }));
    }
  };

  const run = async (action: DevAction) => {
    setDevError(null);
    const caller = { number: number.trim(), name: name.trim() || undefined };
    if (mode !== "service") {
      if (action === "remote-answer") simulateRemoteAnswer();
      else if (action === "remote-hangup") simulateRemoteHangup();
      else simulateIncomingCall(caller.number, caller.name);
      return;
    }
    try {
      const baseUrl = await getBluetoothEndpoint();
      // The route's default target is the first call; answer the ringing outgoing one.
      await devTelephony(
        baseUrl,
        action === "incoming" || action === "waiting"
          ? { action, ...caller }
          : action === "remote-answer"
            ? { action, callId: outgoing?.id }
            : { action },
      );
    } catch (error) {
      setDevError(
        error instanceof BluetoothRequestError && error.status === 404
          ? t("debug.phone.devRouteMissing")
          : t("debug.phone.failed", { reason: describe(error) }),
      );
    }
  };

  return (
    <section className="rounded-[20px] border border-white/10 bg-black/20 backdrop-blur-md p-6 space-y-4">
      <div className="flex items-center gap-3">
        <Phone className="w-5 h-5 text-warm-300" strokeWidth={2} />
        <h2 className="text-xs uppercase tracking-widest text-warm-100 font-semibold">
          {t("debug.phone.title")}
        </h2>
        <span className="ml-auto text-[10px] uppercase tracking-wider text-white/40 font-mono">
          {t("debug.phone.mode", { mode })}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={BUTTON} disabled={!ready} onClick={() => void pressVoiceAssistant()}>
          <span className="flex items-center gap-2">
            <Mic className="size-4" aria-hidden="true" />
            {t("debug.phone.voiceAssistant")}
          </span>
        </button>
        {voiceResult && (
          <span role="status" className="text-sm text-warm-200">
            {voiceResult}
          </span>
        )}
      </div>

      <div className="flex gap-3">
        <input
          aria-label={t("debug.phone.number")}
          className={INPUT}
          value={number}
          onChange={(event) => setNumber(event.target.value)}
        />
        <input
          aria-label={t("debug.phone.name")}
          className={INPUT}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={BUTTON}
          disabled={!ready || !number.trim()}
          onClick={() => void run("incoming")}
        >
          {t("debug.phone.incoming")}
        </button>
        <button
          type="button"
          className={BUTTON}
          disabled={!ready || !hasCall || !number.trim()}
          onClick={() => void run("waiting")}
        >
          {t("debug.phone.waiting")}
        </button>
        <button
          type="button"
          className={BUTTON}
          disabled={!ready || !outgoing}
          onClick={() => void run("remote-answer")}
        >
          {t("debug.phone.remoteAnswer")}
        </button>
        <button
          type="button"
          className={BUTTON}
          disabled={!ready || !hasCall}
          onClick={() => void run("remote-hangup")}
        >
          {t("debug.phone.remoteHangup")}
        </button>
      </div>

      {devError && (
        <p role="alert" className="text-sm text-warm-200">
          {devError}
        </p>
      )}

      <ul className="space-y-1 font-mono text-xs text-white/60">
        {calls.length === 0 ? (
          <li>{t("debug.phone.noCalls")}</li>
        ) : (
          calls.map((call) => (
            <li key={call.id} className="flex gap-3">
              <span className="w-20 text-warm-300">{call.state}</span>
              <span>{call.contactName ?? call.number}</span>
              <span className="truncate text-white/30">{call.id}</span>
            </li>
          ))
        )}
      </ul>
    </section>
  );
}
