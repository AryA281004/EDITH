import { useEffect, useRef, useState } from 'react';
import { Camera, Minimize2, Maximize2, Monitor, Upload, X, ScanEye } from 'lucide-react';

export function VisionMode({
  onExit,
  onCaptureFrame,
  busy,
}: {
  onExit: () => void;
  onCaptureFrame: (base64Jpeg: string, prompt: string) => void;
  busy: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const activeStreamRef = useRef<MediaStream | null>(null);
  const [minimized, setMinimized] = useState(false);
  const [sourceMode, setSourceMode] = useState<'camera' | 'screen'>('camera');
  const [camError, setCamError] = useState<string | null>(null);
  const [uploadedPreview, setUploadedPreview] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('Analyze this frame. Identify objects, text, or tactical details.');

  const stopStream = () => {
    activeStreamRef.current?.getTracks().forEach((t) => t.stop());
    activeStreamRef.current = null;
  };

  useEffect(() => {
    let active = true;
    stopStream();
    setCamError(null);

    const startSource = async () => {
      try {
        const s =
          sourceMode === 'screen'
            ? await navigator.mediaDevices.getDisplayMedia({ video: true })
            : await navigator.mediaDevices.getUserMedia({
                video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
              });
        if (!active) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        activeStreamRef.current = s;
        if (videoRef.current) {
          videoRef.current.srcObject = s;
          void videoRef.current.play().catch(() => {});
        }
      } catch (err) {
        if (active) {
          setCamError((err as Error).message || `${sourceMode === 'screen' ? 'Screen capture' : 'Camera'} unavailable`);
        }
      }
    };

    void startSource();

    return () => {
      active = false;
      stopStream();
    };
  }, [sourceMode]);

  const snapAndAnalyze = () => {
    if (uploadedPreview) {
      onCaptureFrame(uploadedPreview, prompt);
      return;
    }
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(960, v.videoWidth);
    canvas.height = Math.round((canvas.width / v.videoWidth) * v.videoHeight);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    onCaptureFrame(dataUrl, prompt);
  };

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setUploadedPreview(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  return (
    <div
      className={
        minimized
          ? 'fixed bottom-24 right-5 z-30 w-72 rounded-xl overflow-hidden border shadow-2xl'
          : 'fixed inset-x-0 top-16 bottom-24 z-20 mx-auto max-w-4xl px-4 flex flex-col justify-center'
      }
      style={{
        borderColor: 'color-mix(in srgb, var(--acc, #ff2a1f) 35%, transparent)',
        background: minimized ? 'rgba(12, 6, 8, 0.92)' : 'transparent',
      }}
    >
      <div
        className="relative rounded-2xl overflow-hidden border flex flex-col h-full max-h-[540px]"
        style={{
          background: 'rgba(12, 6, 8, 0.9)',
          borderColor: 'color-mix(in srgb, var(--acc, #ff2a1f) 38%, transparent)',
          backdropFilter: 'blur(14px)',
        }}
      >
        <div
          className="flex items-center justify-between px-4 py-2.5 shrink-0 gap-3"
          style={{ borderBottom: '1px solid rgba(255,255,255,0.08)' }}
        >
          <div className="flex items-center gap-2 text-xs hud-mono" style={{ color: 'var(--acc, #ff2a1f)' }}>
            <Camera size={14} />
            <span>E.D.I.T.H. OPTICAL TARGETING · {sourceMode === 'screen' ? 'SCREEN' : 'CAMERA'}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setUploadedPreview(null);
                setSourceMode((m) => (m === 'camera' ? 'screen' : 'camera'));
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border border-white/15 text-slate-200 hover:border-red-400 cursor-pointer whitespace-nowrap"
            >
              <Monitor size={12} />
              <span>{sourceMode === 'camera' ? 'Share Screen' : 'Use Camera'}</span>
            </button>
            <button
              type="button"
              onClick={() => setMinimized((m) => !m)}
              className="p-1.5 rounded-lg hover:bg-white/10 text-slate-300 cursor-pointer"
              aria-label={minimized ? 'Expand vision feed' : 'Minimize vision feed'}
            >
              {minimized ? <Maximize2 size={14} /> : <Minimize2 size={14} />}
            </button>
            <button
              type="button"
              onClick={onExit}
              className="p-1.5 rounded-lg hover:bg-white/10 text-slate-300 cursor-pointer"
              aria-label="Exit vision mode"
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="relative flex-1 min-h-[200px] bg-black/75 flex items-center justify-center overflow-hidden">
          {uploadedPreview ? (
            <img
              src={uploadedPreview}
              alt="Uploaded frame for optical analysis"
              className="w-full h-full object-contain"
              referrerPolicy="no-referrer"
            />
          ) : camError ? (
            <div className="text-center px-6 py-8 max-w-md space-y-3">
              <p className="text-sm text-slate-300">
                {sourceMode === 'screen' ? 'Screen capture' : 'Webcam'} unavailable ({camError}). Share your screen or upload an image frame for E.D.I.T.H. optical analysis.
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setSourceMode('screen')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium cursor-pointer border border-white/20 text-slate-200 hover:border-red-400"
                >
                  <Monitor size={14} /> Share Screen
                </button>
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium cursor-pointer border"
                  style={{
                    borderColor: 'var(--acc, #ff2a1f)',
                    color: 'var(--acc, #ff2a1f)',
                    background: 'color-mix(in srgb, var(--acc, #ff2a1f) 12%, transparent)',
                  }}
                >
                  <Upload size={14} /> Upload Image Frame
                </button>
              </div>
            </div>
          ) : (
            <video ref={videoRef} muted playsInline className="w-full h-full object-cover" />
          )}

          {/* OpenUltron Optical Corner Brackets */}
          <div className="pointer-events-none absolute inset-4 rounded-lg">
            <div className="absolute top-0 left-0 w-5 h-5 border-t-2 border-l-2" style={{ borderColor: 'color-mix(in srgb, var(--acc, #ff2a1f) 65%, transparent)' }} />
            <div className="absolute top-0 right-0 w-5 h-5 border-t-2 border-r-2" style={{ borderColor: 'color-mix(in srgb, var(--acc, #ff2a1f) 65%, transparent)' }} />
            <div className="absolute bottom-0 left-0 w-5 h-5 border-b-2 border-l-2" style={{ borderColor: 'color-mix(in srgb, var(--acc, #ff2a1f) 65%, transparent)' }} />
            <div className="absolute bottom-0 right-0 w-5 h-5 border-b-2 border-r-2" style={{ borderColor: 'color-mix(in srgb, var(--acc, #ff2a1f) 65%, transparent)' }} />
          </div>
        </div>

        {!minimized && (
          <div
            className="flex items-center gap-2 p-3 shrink-0"
            style={{ borderTop: '1px solid rgba(255,255,255,0.08)' }}
          >
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleFile}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="px-3 py-2 rounded-lg text-xs border border-white/15 text-slate-300 hover:text-white cursor-pointer whitespace-nowrap shrink-0"
            >
              <Upload size={13} className="inline mr-1.5" />
              Upload Frame
            </button>
            <input
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Ask E.D.I.T.H. about this frame…"
              className="flex-1 min-w-0 px-3 py-2 rounded-lg text-sm bg-black/40 border border-white/15 text-white outline-none"
            />
            <button
              type="button"
              disabled={busy || (!uploadedPreview && !!camError)}
              onClick={snapAndAnalyze}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-40 whitespace-nowrap shrink-0"
              style={{
                background: 'var(--acc, #ff2a1f)',
                color: '#ffffff',
              }}
            >
              <ScanEye size={14} /> Analyze Frame
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
