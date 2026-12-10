import React, { useEffect, useState } from 'react';
import { ShieldCheck, Download, X, CheckCircle2, Loader2 } from 'lucide-react';

interface HttpsStatusResponse {
  enabled: boolean;
  httpsPort?: number;
  httpsLocalUrl?: string;
  httpsLanUrl?: string;
  certTrusted: boolean;
  canAutoTrust: boolean;
  platform: string;
}

const DISMISS_KEY = 'lg_https_trust_dismissed_v1';

export const HttpsTrustBanner: React.FC<{ apiBaseUrl: string }> = ({ apiBaseUrl }) => {
  const [status, setStatus] = useState<HttpsStatusResponse | null>(null);
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISS_KEY) === '1');
  const [busy, setBusy] = useState(false);
  const [resultMsg, setResultMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (dismissed) return;
    // Skip inside Tauri desktop webview where localhost/custom scheme is already trusted
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) return;

    let cancelled = false;
    fetch(`${apiBaseUrl.replace(/\/+$/, '')}/api/https/status`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: HttpsStatusResponse | null) => {
        if (!cancelled && data && data.enabled && !data.certTrusted) {
          setStatus(data);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [apiBaseUrl, dismissed]);

  if (dismissed || !status || !status.enabled || status.certTrusted) {
    return null;
  }

  const handleDismiss = () => {
    localStorage.setItem(DISMISS_KEY, '1');
    setDismissed(true);
  };

  const handleTrustYes = async () => {
    setBusy(true);
    setResultMsg(null);
    try {
      const res = await fetch(`${apiBaseUrl.replace(/\/+$/, '')}/api/https/trust`, {
        method: 'POST',
      });
      const data = await res.json();
      if (data?.ok) {
        setResultMsg({
          ok: true,
          text: data.message || 'Trusted! Restart your browser to clear the warning.',
        });
        localStorage.setItem(DISMISS_KEY, '1');
        setTimeout(() => setDismissed(true), 6000);
      } else {
        setResultMsg({
          ok: false,
          text: data?.message || 'Certificate trust was not completed.',
        });
      }
    } catch {
      setResultMsg({ ok: false, text: 'Could not reach LocalGravity server.' });
    } finally {
      setBusy(false);
    }
  };

  const isHttpLan =
    typeof window !== 'undefined' &&
    window.location.protocol === 'http:' &&
    !['localhost', '127.0.0.1'].includes(window.location.hostname);

  return (
    <div className="fixed bottom-4 right-4 z-[90] w-[340px] max-w-[calc(100vw-2rem)] rounded-2xl bg-[#10131C]/95 backdrop-blur-2xl border border-[#8AB4F8]/30 shadow-[0_18px_50px_rgba(0,0,0,0.65)] p-3.5 text-[#E8EAED]">
      <div className="flex items-start gap-2.5">
        <div className="p-2 rounded-xl bg-[#8AB4F8]/15 text-[#8AB4F8] shrink-0">
          {resultMsg?.ok ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <ShieldCheck className="w-4 h-4" />}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-white">Trust LocalGravity HTTPS?</h4>
            <button
              type="button"
              onClick={handleDismiss}
              className="p-0.5 rounded text-zinc-500 hover:text-zinc-200 cursor-pointer"
              title="Dismiss"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <p className="text-[11px] text-zinc-400 mt-1 leading-relaxed">
            Install the local self-signed certificate so Chrome shows a secure padlock and Go Live mic works over LAN with no warnings.
          </p>

          {resultMsg && (
            <div
              className={`mt-2 text-[11px] px-2.5 py-1.5 rounded-lg border ${
                resultMsg.ok
                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-200'
                  : 'bg-rose-500/15 border-rose-500/30 text-rose-200'
              }`}
            >
              {resultMsg.text}
            </div>
          )}

          {!resultMsg?.ok && (
            <div className="flex flex-wrap items-center gap-2 mt-3">
              {status.canAutoTrust ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleTrustYes()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#8AB4F8] hover:bg-[#A6C8FF] text-[#090B10] text-[11px] font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {busy && <Loader2 className="w-3 h-3 animate-spin" />}
                  <span>{busy ? 'Installing...' : 'Yes, Trust Now'}</span>
                </button>
              ) : (
                <a
                  href={`${apiBaseUrl.replace(/\/+$/, '')}/api/https/cert.crt`}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#8AB4F8] hover:bg-[#A6C8FF] text-[#090B10] text-[11px] font-semibold transition-colors"
                >
                  <Download className="w-3 h-3" />
                  <span>Download Cert</span>
                </a>
              )}

              {isHttpLan && status.httpsLanUrl && (
                <a
                  href={status.httpsLanUrl}
                  className="px-2.5 py-1.5 rounded-lg bg-white/8 hover:bg-white/14 text-zinc-200 text-[11px] font-medium transition-colors"
                >
                  Switch to HTTPS
                </a>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={handleDismiss}
                className="px-2.5 py-1.5 rounded-lg bg-white/6 hover:bg-white/12 text-zinc-400 hover:text-white text-[11px] font-medium transition-colors cursor-pointer"
              >
                No Thanks
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
