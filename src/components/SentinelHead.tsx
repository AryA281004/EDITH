import React, { useEffect, useRef, useState } from 'react';
import type { SentinelAnchors, TransitionStateRef } from './SentinelTransitionCanvas';

export type SentinelState = 'idle' | 'listening' | 'thinking' | 'speaking' | 'error';

export interface SentinelLoadInfo {
  stage: string;
  progress: number;
  ready: boolean;
  error: string | null;
}

export interface SentinelHeadProps {
  /** Current voice assistant phase. */
  state: SentinelState;
  /** Whether the sentinel iframe should actively render & be visible (false = preloaded & paused in background, never display: none). */
  visible: boolean;
  /** True when user asked to awaken before preload started; kicks off deferred init immediately. */
  wake?: boolean;
  /** Optional static or throttled audio level in [0, 1]. */
  level?: number;
  /** Optional mutable ref polled smoothly inside the iframe bridge (avoids 60 Hz React re-renders). */
  levelRef?: React.MutableRefObject<number>;
  /** Shared live transition ref synced to the iframe's reveal/eye/mountain shader uniforms. */
  transitionRef?: React.MutableRefObject<TransitionStateRef>;
  /** Called when the iframe posts projected 3D head/eye/chest anchors in normalized [0..1] viewport coords. */
  onAnchors?: (anchors: SentinelAnchors) => void;
  /** Incremented by parent to force a clean reload on retry. */
  reloadKey?: number;
  /** Called on real staged loader updates (scripts, model, reshaping, particles, shaders, frame, ready, error). */
  onLoadProgress?: (info: SentinelLoadInfo) => void;
  /** Extra CSS opacity (0..1) controlled by the transition orchestrator. */
  opacity?: number;
  className?: string;
}

/**
 * Self-contained WebGL2/Three.js holographic Sentinel voice avatar hosted in a
 * same-origin iframe (`public/sentinel-head/index.html`). Always stays mounted
 * and full-size (never `display: none`) so it preloads in the background, then
 * pauses rendering whenever hidden.
 */
export const SentinelHead: React.FC<SentinelHeadProps> = ({
  state,
  visible,
  wake = false,
  level = 0,
  levelRef,
  transitionRef,
  onAnchors,
  reloadKey = 0,
  onLoadProgress,
  opacity = 1,
  className,
}) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [ready, setReady] = useState(false);
  const stateRef = useRef<SentinelState>(state);
  const visibleRef = useRef<boolean>(visible);
  const levelPropRef = useRef<number>(level);
  const liveLevelRef = useRef<React.MutableRefObject<number> | undefined>(levelRef);
  const onLoadProgressRef = useRef(onLoadProgress);
  const onAnchorsRef = useRef(onAnchors);
  const lastSentLevelRef = useRef<number>(-1);
  const lastSentTransitionRef = useRef<number>(-1);

  stateRef.current = state;
  visibleRef.current = visible;
  levelPropRef.current = level;
  liveLevelRef.current = levelRef;
  onLoadProgressRef.current = onLoadProgress;
  onAnchorsRef.current = onAnchors;

  const postToFrame = (payload: Record<string, unknown>) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      win.postMessage(payload, window.location.origin);
    } catch {
      // Ignore transient detached iframe errors during unmount.
    }
  };

  // Reset ready flag when parent requests a retry remount.
  useEffect(() => {
    if (reloadKey > 0) {
      setReady(false);
      lastSentLevelRef.current = -1;
      lastSentTransitionRef.current = -1;
    }
  }, [reloadKey]);

  // Wake deferred iframe preload immediately if requested before ready.
  useEffect(() => {
    if ((wake || visible) && !ready) {
      postToFrame({ type: 'sentinel-wake', hidden: false });
    }
  }, [wake, visible, ready]);

  // Push visibility / pause toggle immediately.
  useEffect(() => {
    if (!ready) return;
    postToFrame({ hidden: !visible || document.hidden });
  }, [visible, ready]);

  // Push state updates immediately whenever state changes while ready.
  useEffect(() => {
    if (!ready) return;
    const lvl = liveLevelRef.current ? liveLevelRef.current.current : levelPropRef.current;
    const clamped = Number.isFinite(lvl) ? Math.min(1, Math.max(0, lvl)) : 0;
    lastSentLevelRef.current = clamped;
    postToFrame({ state, level: clamped });
  }, [state, ready]);

  // Forward live transition progress & mic/voice audio levels smoothly (~30–60 Hz only when active).
  useEffect(() => {
    if (!ready) return;
    let raf = 0;
    let lastAudioAt = 0;

    const step = (now: number) => {
      raf = requestAnimationFrame(step);
      const tr = transitionRef?.current;
      if (tr) {
        const tp = Math.min(1, Math.max(0, tr.progress));
        if (Math.abs(tp - lastSentTransitionRef.current) > 0.002 || (tr.active && tp !== lastSentTransitionRef.current)) {
          lastSentTransitionRef.current = tp;
          postToFrame({ transition: tp, hidden: (!visibleRef.current && !tr.active) || document.hidden });
        }
      }

      if (visibleRef.current && now - lastAudioAt >= 40) {
        const s = stateRef.current;
        if (s === 'listening' || s === 'speaking') {
          lastAudioAt = now;
          const raw = liveLevelRef.current ? liveLevelRef.current.current : levelPropRef.current;
          const clamped = Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0;
          if (Math.abs(clamped - lastSentLevelRef.current) > 0.015 || (clamped > 0.02 && Math.abs(clamped - lastSentLevelRef.current) > 0.005)) {
            lastSentLevelRef.current = clamped;
            postToFrame({ level: clamped });
          }
        }
      }
    };

    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [ready, transitionRef]);

  // Listen for same-origin staged progress, anchors, ready, and context-loss events.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      if (e.source !== iframeRef.current?.contentWindow) return;
      const d = e.data;
      if (!d || typeof d !== 'object') return;

      if (d.type === 'sentinel-anchors' && d.anchors) {
        onAnchorsRef.current?.(d.anchors as SentinelAnchors);
        return;
      }

      if (d.type === 'sentinel-progress') {
        const info: SentinelLoadInfo = {
          stage: typeof d.stage === 'string' ? d.stage : 'scripts',
          progress: typeof d.progress === 'number' ? Math.min(1, Math.max(0, d.progress)) : 0,
          ready: Boolean(d.ready),
          error: typeof d.error === 'string' ? d.error : null,
        };
        if (info.ready) {
          setReady(true);
          const raw = liveLevelRef.current ? liveLevelRef.current.current : levelPropRef.current;
          const tp = transitionRef?.current ? transitionRef.current.progress : visibleRef.current ? 1 : 0;
          lastSentTransitionRef.current = tp;
          postToFrame({
            state: stateRef.current,
            level: Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0,
            transition: tp,
            hidden: !visibleRef.current || document.hidden,
          });
        } else if (info.error) {
          setReady(false);
        }
        onLoadProgressRef.current?.(info);
        return;
      }

      if (typeof d.ready === 'boolean') {
        setReady(d.ready);
        if (d.ready) {
          const raw = liveLevelRef.current ? liveLevelRef.current.current : levelPropRef.current;
          const tp = transitionRef?.current ? transitionRef.current.progress : visibleRef.current ? 1 : 0;
          lastSentTransitionRef.current = tp;
          postToFrame({
            state: stateRef.current,
            level: Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0,
            transition: tp,
            hidden: !visibleRef.current || document.hidden,
          });
          onLoadProgressRef.current?.({ stage: 'ready', progress: 1, ready: true, error: null });
        } else if (d.error) {
          onLoadProgressRef.current?.({ stage: 'error', progress: 0, ready: false, error: String(d.error) });
        }
      }
    };

    const onVisibility = () => {
      postToFrame({ hidden: !visibleRef.current || document.hidden });
    };

    window.addEventListener('message', onMessage);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('message', onMessage);
      document.removeEventListener('visibilitychange', onVisibility);
      postToFrame({ hidden: true });
    };
  }, [transitionRef]);

  const handleLoad = () => {
    const raw = liveLevelRef.current ? liveLevelRef.current.current : levelPropRef.current;
    postToFrame({
      type: 'sentinel-ping',
      state: stateRef.current,
      level: Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0,
      hidden: !visibleRef.current || document.hidden,
    });
  };

  return (
    <iframe
      key={reloadKey}
      ref={iframeRef}
      src="/sentinel-head/index.html"
      title="E.D.I.T.H. Sentinel"
      data-testid="sentinel-head-frame"
      aria-hidden="true"
      tabIndex={-1}
      onLoad={handleLoad}
      className={className}
      style={{
        width: '100%',
        height: '100%',
        border: 0,
        display: 'block',
        background: 'transparent',
        pointerEvents: 'none',
        opacity,
      }}
    />
  );
};

export default SentinelHead;
