import type React from 'react';
import { X } from 'lucide-react';
import { ALL_MODELS, type ProviderPreference } from '../../lib/providers';
import {
  ACCENTS,
  GEMINI_VOICES,
  HUD_DEFAULTS,
  type Accent,
  type HudSettings,
} from './HudMeters';

interface HudSettingsDrawerProps {
  settings: HudSettings;
  voices: SpeechSynthesisVoice[];
  onUpdate: (patch: Partial<HudSettings>) => void;
  onChangeEars: (ears: HudSettings['ears']) => void;
  onClose: () => void;
}

export function HudSettingsDrawer({
  settings,
  voices,
  onUpdate,
  onChangeEars,
  onClose,
}: HudSettingsDrawerProps) {
  return (
    <div className="jv-scrim" onClick={onClose}>
      <aside
        className="jv-drawer"
        role="dialog"
        aria-label="E.D.I.T.H. HUD settings"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="jv-drawer-head">
          <h2>HUD Settings</h2>
          <button type="button" className="jv-icon" onClick={onClose} aria-label="Close settings">
            <X size={18} />
          </button>
        </div>

        <fieldset>
          <legend>Theme Accent</legend>
          <div className="jv-swatches">
            {(Object.keys(ACCENTS) as Accent[]).map((k) => (
              <button
                type="button"
                key={k}
                className={settings.accent === k ? 'on' : ''}
                style={{ '--sw': ACCENTS[k].c } as React.CSSProperties}
                onClick={() => onUpdate({ accent: k })}
                aria-label={ACCENTS[k].label}
                aria-pressed={settings.accent === k}
              />
            ))}
          </div>
        </fieldset>

        <label>
          Look
          <select
            value={settings.visualMode}
            onChange={(e) => onUpdate({ visualMode: e.target.value as HudSettings['visualMode'] })}
          >
            <option value="auto">Auto (Orb Standby · Sentinel Awaken)</option>
            <option value="sentinel">Humanoid (Sentinel 3D Always Active)</option>
            <option value="orb">Orb Mode Only</option>
          </select>
        </label>

        <label>
          Core
          <select value={settings.orb} onChange={(e) => onUpdate({ orb: e.target.value as HudSettings['orb'] })}>
            <option value="neural">Neural Orb (WebGL2 particle cloud)</option>
            <option value="classic">Classic Web (2D Canvas sphere)</option>
          </select>
        </label>

        <label>
          AI Provider
          <select
            value={settings.provider}
            onChange={(e) => onUpdate({ provider: e.target.value as ProviderPreference })}
          >
            <option value="auto">Auto (NVIDIA NIM / Gemini fallback)</option>
            <option value="nvidia">NVIDIA NIM + SystemOne</option>
            <option value="gemini">Google Gemini API</option>
          </select>
        </label>

        <label>
          Brain Model
          <select value={settings.model} onChange={(e) => onUpdate({ model: e.target.value })}>
            <option value="auto">Auto (Best Available Model)</option>
            {ALL_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label} ({m.provider === 'nvidia' ? 'NVIDIA' : 'Gemini'})
              </option>
            ))}
          </select>
        </label>

        <label>
          Speech Recognition
          <select value={settings.ears} onChange={(e) => onChangeEars(e.target.value as HudSettings['ears'])}>
            <option value="wispr">Wispr Flow Streaming STT (Live Captions + Any Brain)</option>
            <option value="live">E.D.I.T.H. Live Duplex (Native Speech-to-Speech)</option>
            <option value="pinpoint">Vocal VAD + Server WAV (16kHz + Gemini)</option>
            <option value="transcribe">Push-to-Talk / Server WAV (16kHz)</option>
            <option value="browser">Browser Instant (Web Speech API)</option>
          </select>
        </label>

        <label>
          Spoken Language
          <select value={settings.lang} onChange={(e) => onUpdate({ lang: e.target.value as HudSettings['lang'] })}>
            <option value="en-US">English (US)</option>
            <option value="en-GB">English (UK)</option>
            <option value="en-IN">English (India)</option>
            <option value="hi-IN">Hindi (E.D.I.T.H. replies in Hindi)</option>
          </select>
        </label>

        <label>
          Voice Engine
          <select value={settings.engine} onChange={(e) => onUpdate({ engine: e.target.value as HudSettings['engine'] })}>
            <option value="edith">E.D.I.T.H. Neural Voice (Streaming 24kHz PCM)</option>
            <option value="browser">Browser Fallback (&lt;50ms Local Speech)</option>
          </select>
        </label>

        {settings.engine === 'browser' ? (
          <label>
            Browser Voice
            <select value={settings.browserVoice} onChange={(e) => onUpdate({ browserVoice: e.target.value })}>
              <option value="">Auto (best available)</option>
              {voices
                .filter((v) => /^en/i.test(v.lang))
                .map((v) => (
                  <option key={v.name} value={v.name}>
                    {v.name} · {v.lang}
                  </option>
                ))}
            </select>
          </label>
        ) : (
          <label>
            Neural Voice Persona
            <select value={settings.geminiVoice} onChange={(e) => onUpdate({ geminiVoice: e.target.value })}>
              {GEMINI_VOICES.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}

        <label>
          Speaking Speed <output>{settings.rate.toFixed(2)}×</output>
          <input
            type="range"
            min="0.7"
            max="1.5"
            step="0.05"
            value={settings.rate}
            onChange={(e) => onUpdate({ rate: Number(e.target.value) })}
          />
        </label>

        <label>
          Reply Style
          <select
            value={settings.replyStyle}
            onChange={(e) => onUpdate({ replyStyle: e.target.value as HudSettings['replyStyle'] })}
          >
            <option value="short">Short and snappy</option>
            <option value="detailed">Detailed</option>
          </select>
        </label>

        <label>
          Call Me
          <input value={settings.callMe} onChange={(e) => onUpdate({ callMe: e.target.value })} placeholder="sir" />
        </label>

        <label>
          Created By (local attribution)
          <input
            value={settings.creator}
            onChange={(e) => onUpdate({ creator: e.target.value })}
            placeholder="Your name"
          />
        </label>

        <label>
          Silence Delay Before Reply <output>{settings.pauseMs}ms</output>
          <input
            type="range"
            min="300"
            max="2500"
            step="50"
            value={settings.pauseMs}
            onChange={(e) => onUpdate({ pauseMs: Number(e.target.value) })}
          />
        </label>

        <label className="jv-check">
          <input
            type="checkbox"
            checked={settings.speakReplies}
            onChange={(e) => onUpdate({ speakReplies: e.target.checked })}
          />
          Speak replies out loud (voice &amp; typed)
        </label>

        <label className="jv-check">
          <input
            type="checkbox"
            checked={settings.bargeIn}
            onChange={(e) => onUpdate({ bargeIn: e.target.checked })}
          />
          Interrupt E.D.I.T.H. by talking over it
        </label>

        <label className="jv-check">
          <input
            type="checkbox"
            checked={settings.wakeWord}
            onChange={(e) => onUpdate({ wakeWord: e.target.checked })}
          />
          Require “E.D.I.T.H.” wake word (30s follow-up window)
        </label>

        <button type="button" className="jv-reset" onClick={() => onUpdate(HUD_DEFAULTS)}>
          Reset HUD Defaults
        </button>
      </aside>
    </div>
  );
}
