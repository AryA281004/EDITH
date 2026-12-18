import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Bot,
  ExternalLink,
  ImagePlus,
  Mic,
  Send,
  Sparkles,
  Square,
  Volume2,
  Wrench,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { startPinpointDictation, type PinpointDictationSession } from '../lib/micRecorder';
import { streamSpeakPcm } from '../lib/liveVoiceClient';
import { splitStatusFrames } from '../lib/orbStates';
import { useAppStore, type ToolCallInfo } from '../lib/store';

const STARTER_PROMPTS = [
  'Check the live weather in Tokyo and London right now',
  'Inspect github.com/facebook/react stars and open issues',
  'What is the live Bitcoin & Ethereum price in USD?',
  'Draft an email to pepper@stark.io and set a reminder in 15 minutes',
];

export function ChatPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    conversations,
    activeId,
    selectedModel,
    preferredProvider,
    settings,
    isStreaming,
    streamContent,
    streamToolCalls,
    updateSettings,
    appendMessage,
    setStreaming,
  } = useAppStore();

  const [input, setInput] = useState('');
  const [attachedImage, setAttachedImage] = useState<{ dataUrl: string; mimeType: string } | null>(null);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [dictating, setDictating] = useState<'idle' | 'recording' | 'transcribing'>('idle');
  const [livePreview, setLivePreview] = useState('');

  const abortRef = useRef<AbortController | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const speakAbortRef = useRef<AbortController | null>(null);
  const speakCtxRef = useRef<AudioContext | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const dictationRef = useRef<PinpointDictationSession | null>(null);

  const activeConv = conversations.find((c) => c.id === activeId) ?? conversations[0];

  useEffect(() => {
    const p = searchParams.get('prompt');
    if (p) {
      setInput(p);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    return () => {
      dictationRef.current?.cancel();
    };
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [activeConv?.messages.length, streamContent]);

  const toggleDictation = async () => {
    if (dictating === 'transcribing') return;
    if (dictating === 'recording' && dictationRef.current) {
      setDictating('transcribing');
      const session = dictationRef.current;
      dictationRef.current = null;
      const result = await session.stopAndTranscribe();
      setLivePreview('');
      setDictating('idle');
      if (result.text) {
        setInput((prev) => (prev.trim() ? `${prev.trim()} ${result.text}` : result.text));
      } else {
        toast.info('No speech detected.');
      }
      return;
    }

    try {
      setLivePreview('');
      const session = await startPinpointDictation({
        lang: 'en-US',
        onInterim: (live) => setLivePreview(live),
      });
      dictationRef.current = session;
      setDictating('recording');
    } catch (err) {
      toast.error(`Microphone unavailable: ${(err as Error).message}`);
      setDictating('idle');
    }
  };

  const speakMessage = async (msgId: string, text: string) => {
    speakAbortRef.current?.abort();
    speakAbortRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (speakingMsgId === msgId) {
      setSpeakingMsgId(null);
      return;
    }
    setSpeakingMsgId(msgId);
    const clean = text.replace(/[#*`>\[\]]/g, '').slice(0, 1200);
    try {
      const ctx = speakCtxRef.current ?? new AudioContext({ sampleRate: 24000 });
      speakCtxRef.current = ctx;
      const analyser = ctx.createAnalyser();
      analyser.connect(ctx.destination);
      const ac = new AbortController();
      speakAbortRef.current = ac;
      const ok = await streamSpeakPcm({
        text: clean,
        voice: 'Kore',
        ctx,
        analyser,
        signal: ac.signal,
        isCancelled: () => ac.signal.aborted,
      });
      if (speakAbortRef.current === ac) speakAbortRef.current = null;
      if (ok) {
        setSpeakingMsgId((cur) => (cur === msgId ? null : cur));
        return;
      }
    } catch {
      // Fallback to unary WAV or SpeechSynthesis
    }
    try {
      const r = await fetch('/api/edith/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: clean, voice: 'Kore' }),
      });
      if (r.ok) {
        const blob = await r.blob();
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        audioRef.current = audio;
        audio.onended = () => {
          URL.revokeObjectURL(url);
          setSpeakingMsgId(null);
        };
        await audio.play();
        return;
      }
    } catch {
      // Fallback to SpeechSynthesis
    }
    if ('speechSynthesis' in window && window.speechSynthesis.getVoices().length > 0) {
      window.speechSynthesis.cancel();
      const utt = new SpeechSynthesisUtterance(text.replace(/[#*`]/g, '').slice(0, 800));
      utt.onend = () => setSpeakingMsgId(null);
      utt.onerror = () => setSpeakingMsgId(null);
      window.speechSynthesis.speak(utt);
    } else {
      setSpeakingMsgId(null);
    }
  };

  const handleFileChange = (file?: File) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setAttachedImage({ dataUrl: reader.result, mimeType: file.type || 'image/jpeg' });
      }
    };
    reader.readAsDataURL(file);
  };

  const sendMessage = async (overridePrompt?: string) => {
    const prompt = (overridePrompt ?? input).trim();
    if ((!prompt && !attachedImage) || isStreaming || !activeConv) return;

    const imagePayload = attachedImage;
    setInput('');
    setAttachedImage(null);

    const userMsgId = `msg-${Date.now()}`;
    appendMessage(activeConv.id, {
      id: userMsgId,
      role: 'user',
      content: prompt || 'Analyze this attached image.',
      ts: Date.now(),
      imageUrl: imagePayload?.dataUrl,
    });

    const controller = new AbortController();
    abortRef.current = controller;
    setStreaming(true, '', []);

    const t0 = Date.now();
    let accumulatedText = '';
    const liveTools: ToolCallInfo[] = [];

    try {
      const history = activeConv.messages.slice(-8).map((m) => ({
        role: m.role,
        content: m.content,
      }));

      const res = await fetch('/api/edith/reply-stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          message: prompt || 'Describe this image and extract key technical insights.',
          history,
          model: selectedModel === 'auto' ? undefined : selectedModel,
          provider: preferredProvider,
          channel: 'chat',
          deepResearch: settings.deepResearch,
          imageBase64: imagePayload?.dataUrl,
          imageMimeType: imagePayload?.mimeType,
        }),
      });

      if (!res.ok || !res.body) {
        const errJson = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        throw new Error(errJson.error || `HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const { text, events, rest } = splitStatusFrames(buf);
        buf = rest;

        for (const ev of events) {
          if (ev.type === 'tool') {
            liveTools.push({ name: ev.name, phase: ev.phase, result: ev.result });
          } else if (ev.type === 'approval') {
            toast.warning(`Approval required: ${ev.description}`);
          } else if (ev.type === 'error') {
            toast.error(ev.message || 'Inference error');
          }
        }
        if (text) {
          accumulatedText += text;
        }
        setStreaming(true, accumulatedText, [...liveTools]);
      }

      if (buf) {
        const { text, events } = splitStatusFrames(buf);
        events.forEach((ev) => {
          if (ev.type === 'approval') toast.warning(`Approval required: ${ev.description}`);
        });
        accumulatedText += text;
      }

      const latencyMs = Date.now() - t0;
      const assistantId = `msg-${Date.now() + 1}`;
      appendMessage(activeConv.id, {
        id: assistantId,
        role: 'assistant',
        content: accumulatedText.trim() || 'Done.',
        ts: Date.now(),
        model: selectedModel,
        latencyMs,
        toolCalls: liveTools.length ? [...liveTools] : undefined,
      });

      if (settings.voiceAutoplay && accumulatedText.trim()) {
        void speakMessage(assistantId, accumulatedText);
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        const msg = (err as Error).message || 'Request failed';
        toast.error(msg);
        appendMessage(activeConv.id, {
          id: `msg-${Date.now() + 2}`,
          role: 'assistant',
          content: `Unable to complete request: ${msg}`,
          ts: Date.now(),
          model: selectedModel,
        });
      }
    } finally {
      abortRef.current = null;
      setStreaming(false, '', []);
    }
  };

  return (
    <div className="flex h-full min-h-0">
      {/* Main Conversation Column */}
      <div className="flex-1 flex flex-col min-w-0 h-full">
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
          <div className="max-w-3xl mx-auto space-y-6">
            {activeConv && activeConv.messages.length === 0 && !isStreaming ? (
              <div className="py-12 text-center space-y-6">
                <div
                  className="w-12 h-12 rounded-2xl mx-auto flex items-center justify-center border"
                  style={{
                    background: 'var(--color-accent-subtle)',
                    borderColor: 'var(--color-accent)',
                    color: 'var(--color-accent)',
                  }}
                >
                  <Bot size={22} />
                </div>
                <div className="space-y-2">
                  <h2 className="font-display text-2xl font-bold tracking-tight">
                    E.D.I.T.H. Tactical Workspace
                  </h2>
                  <p className="text-sm max-w-md mx-auto" style={{ color: 'var(--color-text-secondary)' }}>
                    Even Dead, I&apos;m The Hero. Ask questions, run diagnostics, inspect images, manage reminders, or trigger Search-grounded research.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-left max-w-2xl mx-auto pt-2">
                  {STARTER_PROMPTS.map((sp) => (
                    <button
                      key={sp}
                      type="button"
                      onClick={() => void sendMessage(sp)}
                      className="p-3.5 rounded-xl border text-xs leading-relaxed transition-colors cursor-pointer hover:border-cyan-400/60"
                      style={{
                        background: 'var(--color-surface)',
                        borderColor: 'var(--color-border)',
                        color: 'var(--color-text)',
                      }}
                    >
                      {sp}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              activeConv?.messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[88%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                      msg.role === 'user' ? '' : 'border'
                    }`}
                    style={
                      msg.role === 'user'
                        ? {
                            background: 'var(--color-user-bubble)',
                            color: 'var(--color-user-bubble-text)',
                          }
                        : {
                            background: 'var(--color-surface)',
                            borderColor: 'var(--color-border)',
                            color: 'var(--color-text)',
                          }
                    }
                  >
                    {msg.imageUrl && (
                      <img
                        src={msg.imageUrl}
                        alt="Attached frame"
                        className="max-h-56 rounded-lg mb-2.5 border"
                        style={{ borderColor: 'var(--color-border)' }}
                      />
                    )}

                    {msg.toolCalls && msg.toolCalls.length > 0 && (
                      <div className="mb-2.5 space-y-1">
                        {msg.toolCalls
                          .filter((t) => t.phase === 'end')
                          .map((t, i) => {
                            let launchUrl: string | null = null;
                            try {
                              if (t.result) {
                                const parsed = JSON.parse(t.result) as { launchUrl?: string };
                                if (typeof parsed.launchUrl === 'string' && parsed.launchUrl.startsWith('http')) {
                                  launchUrl = parsed.launchUrl;
                                }
                              }
                            } catch {
                              // ignore
                            }
                            return (
                              <div
                                key={`${t.name}-${i}`}
                                className="flex items-center justify-between gap-2 text-xs hud-mono px-2.5 py-1.5 rounded-lg"
                                style={{
                                  background: 'var(--color-bg-secondary)',
                                  color: 'var(--color-accent)',
                                }}
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <Wrench size={12} className="shrink-0" />
                                  <span className="font-semibold">{t.name}</span>
                                  <span className="truncate" style={{ color: 'var(--color-text-secondary)' }}>
                                    completed
                                  </span>
                                </span>
                                {launchUrl && (
                                  <a
                                    href={launchUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 underline shrink-0"
                                  >
                                    <span>Open</span>
                                    <ExternalLink size={11} />
                                  </a>
                                )}
                              </div>
                            );
                          })}
                      </div>
                    )}

                    {msg.role === 'assistant' ? (
                      <div className="prose prose-sm dark:prose-invert max-w-none [&_p]:my-1.5 [&_ul]:my-1.5 [&_ol]:my-1.5 [&_a]:underline [&_a]:text-cyan-400">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
                      </div>
                    ) : (
                      <div className="whitespace-pre-wrap">{msg.content}</div>
                    )}

                    {msg.role === 'assistant' && (
                      <div
                        className="flex items-center justify-between gap-4 mt-2.5 pt-2 text-[11px] hud-mono"
                        style={{
                          borderTop: '1px solid var(--color-border-subtle)',
                          color: 'var(--color-text-tertiary)',
                        }}
                      >
                        <span>
                          {msg.model || selectedModel}
                          {msg.latencyMs ? ` · ${msg.latencyMs}ms` : ''}
                        </span>
                        <button
                          type="button"
                          onClick={() => void speakMessage(msg.id, msg.content)}
                          className="flex items-center gap-1 hover:opacity-80 cursor-pointer"
                          style={{ color: speakingMsgId === msg.id ? 'var(--color-accent)' : 'var(--color-text-secondary)' }}
                        >
                          <Volume2 size={12} />
                          <span>{speakingMsgId === msg.id ? 'Stop' : 'Speak'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}

            {isStreaming && (
              <div className="flex flex-col items-start">
                <div
                  className="max-w-[88%] rounded-2xl px-4 py-3 text-sm border space-y-2"
                  style={{
                    background: 'var(--color-surface)',
                    borderColor: 'var(--color-accent)',
                  }}
                >
                  {streamToolCalls.length > 0 && (
                    <div className="space-y-1">
                      {streamToolCalls.map((t, idx) => (
                        <div key={`${t.name}-${idx}`} className="flex items-center gap-2 text-xs hud-mono" style={{ color: 'var(--color-accent)' }}>
                          <Wrench size={12} />
                          <span>
                            {t.name} · {t.phase === 'start' ? 'executing…' : 'done'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="prose prose-sm dark:prose-invert max-w-none">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>
                      {streamContent || 'Analyzing tactical context…'}
                    </ReactMarkdown>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Composer */}
        <div
          className="px-4 sm:px-8 py-4 shrink-0"
          style={{ borderTop: '1px solid var(--color-border)', background: 'var(--color-bg)' }}
        >
          <div className="max-w-3xl mx-auto space-y-2.5">
            {attachedImage && (
              <div className="flex items-center gap-2">
                <div className="relative inline-block">
                  <img
                    src={attachedImage.dataUrl}
                    alt="Upload preview"
                    className="h-14 w-14 object-cover rounded-lg border"
                    style={{ borderColor: 'var(--color-border)' }}
                  />
                  <button
                    type="button"
                    onClick={() => setAttachedImage(null)}
                    className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-red-600 text-white flex items-center justify-center cursor-pointer"
                    aria-label="Remove attached image"
                  >
                    <X size={11} />
                  </button>
                </div>
                <span className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                  Image attached for multimodal inspection
                </span>
              </div>
            )}

            <div
              className="flex items-end gap-2 p-2 rounded-2xl border"
              style={{
                background: 'var(--color-surface)',
                borderColor: 'var(--color-border)',
              }}
            >
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => handleFileChange(e.target.files?.[0])}
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="p-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                style={{ color: 'var(--color-text-secondary)' }}
                aria-label="Attach image"
                title="Attach image"
              >
                <ImagePlus size={18} />
              </button>

              <button
                type="button"
                onClick={() => void toggleDictation()}
                disabled={isStreaming || dictating === 'transcribing'}
                className={`p-2 rounded-xl border cursor-pointer transition-colors ${
                  dictating === 'recording' ? 'animate-pulse' : ''
                }`}
                style={{
                  borderColor: dictating === 'recording' ? 'var(--color-accent)' : 'transparent',
                  background: dictating === 'recording' ? 'var(--color-accent-subtle)' : 'transparent',
                  color: dictating === 'recording' ? 'var(--color-accent)' : 'var(--color-text-secondary)',
                }}
                aria-label={dictating === 'recording' ? 'Stop voice dictation' : 'Dictate with pinpoint voice recognition'}
                title={dictating === 'recording' ? 'Stop recording & transcribe (16kHz Pinpoint STT)' : 'Voice dictation (Pinpoint 16kHz STT)'}
              >
                {dictating === 'recording' ? <Square size={16} /> : <Mic size={18} />}
              </button>

              <button
                type="button"
                onClick={() => updateSettings({ deepResearch: !settings.deepResearch })}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium border cursor-pointer shrink-0"
                style={{
                  borderColor: settings.deepResearch ? 'var(--color-accent)' : 'var(--color-border)',
                  background: settings.deepResearch ? 'var(--color-accent-subtle)' : 'transparent',
                  color: settings.deepResearch ? 'var(--color-accent)' : 'var(--color-text-secondary)',
                }}
                title="Toggle Deep Research & Search grounding"
              >
                <Sparkles size={13} />
                <span className="hidden sm:inline">Deep Research</span>
              </button>

              <textarea
                rows={1}
                value={dictating === 'recording' && livePreview ? (input.trim() ? `${input.trim()} ${livePreview}` : livePreview) : input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void sendMessage();
                  }
                }}
                placeholder={
                  dictating === 'recording'
                    ? 'Listening (click square to finish)…'
                    : dictating === 'transcribing'
                      ? 'Refining pinpoint transcript…'
                      : 'Command E.D.I.T.H.…'
                }
                className="flex-1 bg-transparent outline-none text-sm resize-none py-2 px-1 min-h-[38px] leading-5 max-h-36"
              />

              {isStreaming ? (
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  className="p-2.5 rounded-xl bg-red-600 text-white cursor-pointer"
                  aria-label="Stop response"
                >
                  <Square size={15} />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void sendMessage()}
                  disabled={!input.trim() && !attachedImage}
                  className="p-2.5 rounded-xl cursor-pointer disabled:opacity-40"
                  style={{
                    background: 'var(--color-accent)',
                    color: 'var(--color-text-inverse)',
                  }}
                  aria-label="Send message"
                >
                  <Send size={15} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
