import test from 'node:test';
import assert from 'node:assert/strict';
import { luhnValid, redactSecrets, evaluateToolRisk } from './edithSafety';
import {
  isEchoText,
  stripEchoText,
  isBargeIn,
  isStopCommand,
  extractWakeWord,
  cleanForSpeech,
} from './echoFilter';
import { resolveOrbState, OrbParams, splitStatusFrames, FRAME_MARK } from './orbStates';
import { extractVoiceSignature, compareVoiceSignatures } from './voicePrint';
import { createThinkTagStripper, selectProviderAndModel, parseSystemOneDecision } from './providers';
import { BUILTIN_APPS, isSafePublicUrl, shouldEnableActionTools, stripHtmlToText } from './appsCatalog';
import {
  DEFAULT_INSTANCE_POLICY,
  evaluateInstancePermission,
  isSensitiveSecretPath,
  resolveConfinedPath,
  tokenizeSafeCommand,
} from './instanceGuard';
import { extractSpeakableChunk, tryInstantVoiceReflex } from './fastReflex';
import { computeVocalFrameMetrics, extractAudioBands, HandyVadStateMachine, shouldForwardLiveAudio } from './handyVad';
import { base64ToBytes, decodePcm16BytesToFloat32, encodeFloat32ToPcm16Base64 } from './liveVoiceClient';
import {
  buildSlackManifestYaml,
  formatForSlackMrkdwn,
  isAllowedSlackResponseUrl,
  stripSlackCommandText,
} from './slack';
import {
  applyHighPassAndNormalize,
  computeSpeechEnergy,
  encodeWav16kMono,
  normalizeTranscript,
  prepareAudioClipForStt,
  sliceRingBuffer,
  uint8ToBase64,
  wrapPcm16MonoToWav,
} from './audioStt';
import {
  computeBrainSpeedScore,
  computeSystemHealthScore,
  EDITH_CAPABILITIES,
} from './localContext';
import {
  buildCranialSynapseSegments,
  buildSentinelBustPositions,
  ridgeHeightAt,
} from './sentinelGeometry';
import {
  AGENT_TEMPLATES,
  BUILTIN_SKILLS,
  BUILTIN_WORKFLOWS,
  buildWorkflowStages,
  chunkDocumentText,
  interpolateWorkflowTemplate,
  searchKnowledgeChunks,
  validateOllamaEndpoint,
  type KnowledgeChunk,
} from './openUltronCore';
import { EdithEventBus } from '../server/eventBus';

test('safety: Luhn check and secret redaction mask keys, OTPs, and cards', () => {
  assert.equal(luhnValid('4532015112830366'), true);
  assert.equal(luhnValid('4532015112830367'), false);

  const sample =
    'My key is nvapi-abcdefghijklmnop1234 and OTP code is 849201 with card 4532 0151 1283 0366';
  const { redacted, foundTypes } = redactSecrets(sample);
  assert.ok(!redacted.includes('nvapi-abcdefghijklmnop1234'));
  assert.ok(!redacted.includes('849201'));
  assert.ok(!redacted.includes('4532 0151 1283 0366'));
  assert.ok(redacted.includes('[REDACTED_API_KEY]'));
  assert.ok(redacted.includes('[REDACTED_OTP]'));
  assert.ok(redacted.includes('[REDACTED_CARD_0366]'));
  assert.ok(foundTypes.includes('api_key'));
  assert.ok(foundTypes.includes('otp_code'));
  assert.ok(foundTypes.includes('payment_card'));
});

test('safety: approval gate flags sensitive tools and passes read-only tools', () => {
  const emailGate = evaluateToolRisk('send_email', { to: 'pepper@stark.io', subject: 'Status' });
  assert.equal(emailGate.requiresApproval, true);
  assert.equal(emailGate.tier, 'high');

  const memGate = evaluateToolRisk('recall_memories', {});
  assert.equal(memGate.requiresApproval, false);
  assert.equal(memGate.tier, 'low');
});

test('echoFilter: wake word, stop words, echo suppression, and speech cleanup', () => {
  assert.equal(isStopCommand('Edith stop please'), true);
  assert.equal(isStopCommand('tell me the weather'), false);

  const wake = extractWakeWord('Hey Edith, what is on my calendar?');
  assert.equal(wake.matched, true);
  assert.equal(wake.stripped, 'what is on my calendar?');

  const spoken = 'Your afternoon briefing starts with a review of the telemetry array.';
  assert.equal(
    isEchoText('afternoon briefing starts with a review', spoken, [], true, false),
    true,
  );
  assert.equal(
    stripEchoText('afternoon briefing starts with what about weather', spoken, true),
    'what about weather',
  );
  assert.equal(isBargeIn('actually check my reminders now', spoken), true);

  const cleaned = cleanForSpeech('**E.D.I.T.H.** <think>internal</think> built by Google', 'Tony');
  assert.equal(cleaned, 'E.D.I.T.H. created by Tony');
});

test('orbStates: resolves priority states, eases parameters, and parses status frames', () => {
  assert.equal(
    resolveOrbState({
      phase: 'thinking',
      effort: 'hard',
      tools: 1,
      wakeAt: -Infinity,
      doneAt: -Infinity,
      errorAt: 1000,
      now: 1500,
    }),
    'error',
  );
  assert.equal(
    resolveOrbState({
      phase: 'thinking',
      effort: 'hard',
      tools: 1,
      wakeAt: -Infinity,
      doneAt: -Infinity,
      errorAt: -Infinity,
      now: 2000,
    }),
    'tool',
  );

  const params = new OrbParams(0.3);
  const stepped = params.step('hard', 0.1);
  assert.ok(stepped[0] > 0);

  const chunk = `Hello ${FRAME_MARK}${JSON.stringify({ type: 'tool', name: 'weather', phase: 'start' })}\nworld`;
  const parsed = splitStatusFrames(chunk);
  assert.equal(parsed.text, 'Hello world');
  assert.equal(parsed.events.length, 1);
  assert.equal(parsed.events[0].type, 'tool');
});

test('voicePrint: distinguishes matching synthetic speaker tone from different pitch', () => {
  const rate = 16000;
  const makeTone = (freq: number) => {
    const buf = new Float32Array(rate);
    for (let i = 0; i < buf.length; i++) {
      buf[i] = 0.4 * Math.sin((2 * Math.PI * freq * i) / rate) + 0.1 * Math.sin((2 * Math.PI * freq * 2 * i) / rate);
    }
    return buf;
  };
  const ownerVec = extractVoiceSignature(makeTone(180), rate);
  const sameVec = extractVoiceSignature(makeTone(182), rate);
  const strangerVec = extractVoiceSignature(makeTone(950), rate);

  const match = compareVoiceSignatures([ownerVec], sameVec, 0.85);
  const mismatch = compareVoiceSignatures([ownerVec], strangerVec, 0.85);
  assert.equal(match.isOwner, true);
  assert.ok(match.score > mismatch.score);
  assert.equal(mismatch.isOwner, false);
});

test('providers: operates independently on NVIDIA-only, Gemini-only, or dual keys', () => {
  const nvOnly = selectProviderAndModel({
    preferredProvider: 'auto',
    requestedModel: 'gemini-3.5-flash-lite',
    hasNvidia: true,
    hasGemini: false,
  });
  assert.equal(nvOnly.provider, 'nvidia');
  assert.equal(nvOnly.model, 'nvidia/nemotron-3.5-lightning-30b-a3b');
  assert.equal(nvOnly.fallbackUsed, true);

  const nvVision = selectProviderAndModel({
    preferredProvider: 'auto',
    hasNvidia: true,
    hasGemini: true,
    hasImage: true,
  });
  assert.equal(nvVision.provider, 'nvidia');
  assert.equal(nvVision.model, 'nvidia/nemotron-3.5-super-vl-120b-a12b');

  const gemOnly = selectProviderAndModel({
    preferredProvider: 'nvidia',
    requestedModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    hasNvidia: false,
    hasGemini: true,
  });
  assert.equal(gemOnly.provider, 'gemini');
  assert.equal(gemOnly.model, 'gemini-3.5-flash-lite');
  assert.equal(gemOnly.fallbackUsed, true);

  const parsed = parseSystemOneDecision({
    model: 'nvidia/nemotron-3.5-decision-8b',
    answers: {
      safe_to_run: {
        type: 'noul',
        noul: 0.0027,
        probabilities: { yes: 0.0027, no: 0.9973 },
        confidence: 0.9973,
      },
    },
  });
  assert.ok(parsed);
  assert.equal(parsed.safeToRun, false);
  assert.equal(parsed.noProbability, 0.9973);
  assert.equal(parsed.provider, 'nvidia-systemone');

  const nvUltra = selectProviderAndModel({
    preferredProvider: 'auto',
    requestedModel: 'nvidia/nemotron-3-ultra-550b-a55b',
    hasNvidia: true,
    hasGemini: true,
  });
  assert.equal(nvUltra.provider, 'nvidia');
  assert.equal(nvUltra.model, 'nvidia/nemotron-3-ultra-550b-a55b');

  const stripper = createThinkTagStripper();
  const s1 = stripper.push('<thi');
  const s2 = stripper.push('nk>internal GPU reasoning');
  const s3 = stripper.push('</think>\n\nA silicon spark in the night!');
  const s4 = stripper.flush();
  assert.equal(`${s1}${s2}${s3}${s4}`, 'A silicon spark in the night!');
});

test('appsCatalog: enforces SSRF URL boundaries, strips HTML cleanly, and arms action tools', () => {
  assert.equal(isSafePublicUrl('https://api.github.com/repos/facebook/react').valid, true);
  assert.equal(isSafePublicUrl('http://localhost:3000/secret').valid, false);
  assert.equal(isSafePublicUrl('http://127.0.0.1/admin').valid, false);
  assert.equal(isSafePublicUrl('http://169.254.169.254/latest/meta-data').valid, false);
  assert.equal(isSafePublicUrl('http://192.168.1.10').valid, false);
  assert.equal(isSafePublicUrl('javascript:alert(1)').valid, false);

  const clean = stripHtmlToText('<html><script>bad()</script><body><h1>Stark</h1> <p>Systems &amp; Telemetry</p></body></html>');
  assert.equal(clean, 'Stark Systems & Telemetry');

  assert.equal(shouldEnableActionTools('Check the weather in Tokyo', BUILTIN_APPS), true);
  assert.equal(shouldEnableActionTools('Good morning', BUILTIN_APPS), false);
  assert.equal(shouldEnableActionTools('What is the capital of France?', BUILTIN_APPS), false);
});

test('fastReflex: resolves deterministic HUD voice queries and splits first clauses cleanly', () => {
  const math = tryInstantVoiceReflex('what is 25 times 4?', 'sir');
  assert.ok(math);
  assert.equal(math.reply, 'That comes to 100, sir.');

  const greet = tryInstantVoiceReflex('Hey Edith', 'boss');
  assert.ok(greet);
  assert.equal(greet.reply, 'Online and listening, boss.');

  assert.equal(tryInstantVoiceReflex('hello', 'sir')?.reply, 'Online and listening, sir.');
  assert.equal(tryInstantVoiceReflex('Good morning!', 'sir')?.reply, 'Systems online and standing by, sir.');
  assert.equal(tryInstantVoiceReflex('Thank you, Edith', 'sir')?.reply, 'Anytime, sir.');

  assert.equal(tryInstantVoiceReflex('Check live weather in Tokyo', 'sir'), null);

  const chunk = extractSpeakableChunk('London is currently 7 degrees, with light winds blowing.', 14);
  assert.ok(chunk);
  assert.equal(chunk.spoken, 'London is currently 7 degrees,');
  assert.equal(chunk.rest, 'with light winds blowing.');

  const singleSentence = extractSpeakableChunk('That comes to 168, sir.', 48);
  assert.ok(singleSentence);
  assert.equal(singleSentence.spoken, 'That comes to 168, sir.');
  assert.equal(singleSentence.rest, '');

  const tailProtected = extractSpeakableChunk('Everything across the orbital telemetry array looks nominal, sir.', 14);
  assert.ok(tailProtected);
  assert.equal(tailProtected.spoken, 'Everything across the orbital telemetry array looks nominal, sir.');
  assert.equal(tailProtected.rest, '');
});

test('slack: parses mentions, formats mrkdwn, guards response_url, and generates Socket Mode manifest', () => {
  assert.equal(stripSlackCommandText('<@U01BOT> check <https://example.com|example.com>'), 'check https://example.com');
  assert.equal(isAllowedSlackResponseUrl('https://hooks.slack.com/commands/T01/123/abc'), true);
  assert.equal(isAllowedSlackResponseUrl('http://127.0.0.1:8080/hook'), false);
  assert.equal(formatForSlackMrkdwn('**Bold** [link](https://example.com)'), '*Bold* <https://example.com|link>');
  const socketManifest = buildSlackManifestYaml();
  assert.ok(socketManifest.includes('socket_mode_enabled: true'));
  assert.ok(!socketManifest.includes('request_url:'));
});

test('audioStt: encodes 16kHz mono PCM WAV cleanly, slices ring buffer, and gates non-speech', () => {
  // 48kHz 0.5s 440Hz speech-like modulated signal -> downsampled cleanly to 16kHz (8000 samples)
  const sr = 48000;
  const sig = new Float32Array(sr / 2);
  for (let i = 0; i < sig.length; i++) {
    sig[i] = 0.2 * Math.sin((2 * Math.PI * 320 * i) / sr) + 0.08 * Math.sin((2 * Math.PI * 980 * i) / sr);
  }
  const wav = encodeWav16kMono(sig, sr);
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...wav.slice(8, 12)), 'WAVE');
  const view = new DataView(wav.buffer);
  assert.equal(view.getUint16(22, true), 1); // mono
  assert.equal(view.getUint32(24, true), 16000); // 16kHz
  assert.equal(view.getUint16(34, true), 16); // 16-bit
  assert.equal(wav.length, 44 + 8000 * 2);

  // Chunk-safe base64 encoding for large (>64KB) buffers
  const big = new Uint8Array(90_000);
  big.fill(65);
  const b64 = uint8ToBase64(big);
  assert.equal(b64.length, 120_000);

  // Ring buffer wrap-around extraction
  const ring = new Float32Array([10, 20, 30, 40]);
  const sliced = sliceRingBuffer(ring, 6, 2, 6); // indices 2,3,0,1
  assert.deepEqual(Array.from(sliced), [30, 40, 10, 20]);

  // High-pass strips DC offset and normalizes speech; silence is rejected
  const dcPlusSpeech = new Float32Array(sr * 0.4);
  for (let i = 0; i < dcPlusSpeech.length; i++) {
    dcPlusSpeech[i] = 0.35 + 0.05 * Math.sin((2 * Math.PI * 440 * i) / sr);
  }
  const cond = applyHighPassAndNormalize(dcPlusSpeech, sr);
  assert.equal(computeSpeechEnergy(cond).isSpeechLike, true);
  assert.ok(prepareAudioClipForStt(dcPlusSpeech, sr) !== null);
  assert.equal(prepareAudioClipForStt(new Float32Array(sr * 0.4), sr), null);

  const wav24 = wrapPcm16MonoToWav(new Uint8Array([0x01, 0x02, 0x03, 0x04]), 24000);
  assert.equal(String.fromCharCode(...wav24.slice(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...wav24.slice(8, 12)), 'WAVE');
  const wav24View = new DataView(wav24.buffer);
  assert.equal(wav24View.getUint32(24, true), 24000);
  assert.equal(wav24.length, 48);
  assert.deepEqual(Array.from(wav24.slice(44)), [1, 2, 3, 4]);
});

test('audioStt: strips ASR silence hallucinations and restores E.D.I.T.H. & app names accurately', () => {
  assert.equal(normalizeTranscript('[BLANK_AUDIO]'), '');
  assert.equal(normalizeTranscript('Thanks for watching.'), '');
  assert.equal(normalizeTranscript('hey edit check live weather'), 'Hey E.D.I.T.H., check live weather');
  assert.equal(normalizeTranscript('edit my quarterly report'), 'edit my quarterly report');
  assert.equal(
    normalizeTranscript('e d i t h run github lookup on react', { appNames: ['GitHub Lookup'] }),
    'E.D.I.T.H. run GitHub Lookup on react',
  );
});

test('localContext: computes bounded system health, brain speed, and valid capability entries', () => {
  const high = computeSystemHealthScore({ cpuPct: 10, ramPct: 20, diskFreePct: 80, hasAiLink: true });
  const low = computeSystemHealthScore({ cpuPct: 95, ramPct: 95, diskFreePct: 5, hasAiLink: false });
  assert.ok(high >= 75 && high <= 100);
  assert.ok(low >= 0 && low <= 25);

  assert.equal(computeBrainSpeedScore(0), 96);
  assert.equal(computeBrainSpeedScore(280), 98);
  assert.equal(computeBrainSpeedScore(2200), 62);
  assert.equal(computeBrainSpeedScore(6000), 45);

  assert.ok(EDITH_CAPABILITIES.length >= 6);
  for (const cap of EDITH_CAPABILITIES) {
    assert.ok(cap.id && cap.title && cap.summary && cap.samplePrompt && cap.route.startsWith('/'));
  }
});

test('sentinelGeometry: generates finite humanoid bust, cranial synapses, and canyon terrain relief', () => {
  // Canyon valley center stays recessed while flanks have positive relief
  const centerH = ridgeHeightAt(0, -4);
  let maxFlank = -Infinity;
  for (let x = 6; x <= 14; x += 1) {
    for (let z = -10; z <= 2; z += 1) {
      maxFlank = Math.max(maxFlank, ridgeHeightAt(x, z));
    }
  }
  assert.equal(centerH, -4.4);
  assert.ok(maxFlank > centerH + 1.5);

  const bust = buildSentinelBustPositions({ rings: 12, segs: 16 });
  assert.equal(bust.positions.length, 12 * 16 * 3);
  assert.equal(bust.intensity.length, 12 * 16);
  for (let i = 0; i < bust.positions.length; i++) {
    assert.ok(Number.isFinite(bust.positions[i]));
  }

  const syn = buildCranialSynapseSegments(40);
  assert.equal(syn.length, 40 * 6);
  for (let i = 0; i < syn.length; i++) {
    assert.ok(Number.isFinite(syn[i]));
  }
});

test('openUltronCore: chunks documents cleanly, ranks relevant knowledge chunks, and validates Ollama endpoints', () => {
  const longText = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1}: E.D.I.T.H. coordinates Sentinel 3D HUD telemetry and OpenUltron workflow DAG pipelines.`).join('\n\n');
  const pieces = chunkDocumentText(longText, { chunkSize: 300, overlap: 50 });
  assert.ok(pieces.length >= 3);

  const chunks: KnowledgeChunk[] = pieces.map((text, idx) => ({
    id: `c-${idx}`,
    sourceId: 's-1',
    sourceName: 'Architecture Manual',
    index: idx,
    text,
    tokens: Math.ceil(text.length / 4),
    createdAt: Date.now(),
  }));
  chunks.push({
    id: 'c-special',
    sourceId: 's-2',
    sourceName: 'Telegram Gateway Spec',
    index: 0,
    text: 'Telegram Bot Channel validates bot tokens via getMe and dispatches messages through EventBus.',
    tokens: 18,
    createdAt: Date.now(),
  });

  const hits = searchKnowledgeChunks(chunks, 'telegram getMe eventbus', 3);
  assert.ok(hits.length >= 1);
  assert.equal(hits[0].chunk.id, 'c-special');
  assert.ok(hits[0].score > 0);

  assert.equal(validateOllamaEndpoint('http://127.0.0.1:11434/').normalized, 'http://127.0.0.1:11434');
  assert.equal(validateOllamaEndpoint('ftp://bad.host').valid, false);
  assert.ok(AGENT_TEMPLATES.length >= 4);
  assert.ok(BUILTIN_SKILLS.length >= 5);
  assert.ok(BUILTIN_WORKFLOWS.length >= 2);
});

test('openUltronCore: sorts Workflow DAG stages topologically, rejects cycles, and interpolates templates', () => {
  const dag = buildWorkflowStages(BUILTIN_WORKFLOWS[0].nodes);
  assert.equal(dag.valid, true);
  assert.equal(dag.stages.length, 2);
  assert.equal(dag.stages[0].length, 2); // parallel root nodes
  assert.equal(dag.stages[1].length, 1); // downstream synthesis

  const cyclic = buildWorkflowStages([
    { id: 'a', label: 'A', kind: 'tool_call', target: 'x', promptTemplate: '', dependsOn: ['b'] },
    { id: 'b', label: 'B', kind: 'tool_call', target: 'y', promptTemplate: '', dependsOn: ['a'] },
  ]);
  assert.equal(cyclic.valid, false);
  assert.ok(cyclic.error?.includes('cyclic'));

  const out = interpolateWorkflowTemplate('Hello {{input}} -> {{step1}}', 'Stark', { step1: 'Ready' });
  assert.equal(out, 'Hello Stark -> Ready');
});

test('eventBus: publishes events to subscribers and filters history by type', () => {
  const bus = new EdithEventBus();
  const seen: string[] = [];
  const unsub = bus.subscribe((ev) => seen.push(ev.type));
  bus.publish('agent_turn_start', { agentId: 'a1' }, 'test');
  bus.publish('workflow_end', { workflowId: 'w1' }, 'test');
  unsub();
  bus.publish('telemetry_record', { ok: true }, 'test');

  assert.deepEqual(seen, ['agent_turn_start', 'workflow_end']);
  assert.equal(bus.getRecent(10, 'workflow_end').length, 1);
  assert.equal(bus.count(), 3);
});

test('liveVoiceClient: resamples 48kHz Float32 to 16kHz PCM16 base64 and decodes cleanly', () => {
  const input = new Float32Array(480);
  for (let i = 0; i < input.length; i++) {
    input[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48000);
  }
  const b64 = encodeFloat32ToPcm16Base64(input, 48000, 16000);
  assert.ok(b64.length > 0);
  const bytes = base64ToBytes(b64);
  assert.equal(bytes.length, 160 * 2);
  const decoded = decodePcm16BytesToFloat32(bytes);
  assert.equal(decoded.length, 160);
  const peak = decoded.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  assert.ok(peak > 0.45 && peak <= 0.55);
});

test('handyVad: separates vocal-band speech from sub-bass rumble and drives start/end transitions cleanly', () => {
  const sr = 48000;
  const frameLen = 2048;

  // Sub-bass 45Hz HVAC rumble -> filtered out by 90Hz HPF + 260Hz vocal band check
  const rumble = new Float32Array(frameLen);
  for (let i = 0; i < frameLen; i++) {
    rumble[i] = 0.04 * Math.sin((2 * Math.PI * 45 * i) / sr);
  }
  const rumbleMetrics = computeVocalFrameMetrics(rumble, sr, 4);
  assert.equal(rumbleMetrics.isVocal, false);

  // Soft human-like vocal formants (480Hz + 1450Hz) at 0.012 RMS -> detected reliably
  const speech = new Float32Array(frameLen);
  for (let i = 0; i < frameLen; i++) {
    speech[i] = 0.012 * Math.sin((2 * Math.PI * 480 * i) / sr) + 0.008 * Math.sin((2 * Math.PI * 1450 * i) / sr);
  }
  const speechMetrics = computeVocalFrameMetrics(speech, sr, 4);
  assert.equal(speechMetrics.isVocal, true);
  assert.ok(speechMetrics.confidence > 0.4);

  const vad = new HandyVadStateMachine();
  assert.equal(
    vad.step({ metrics: speechMetrics, nowMs: 100, ringPos: 48000, sampleRate: sr, sensitivity: 4, pauseMs: 320 }),
    'none',
  );
  assert.equal(
    vad.step({ metrics: speechMetrics, nowMs: 185, ringPos: 52096, sampleRate: sr, sensitivity: 4, pauseMs: 320 }),
    'speech_start',
  );
  assert.equal(vad.speaking, true);

  const silenceMetrics = computeVocalFrameMetrics(new Float32Array(frameLen), sr, 4);
  assert.equal(
    vad.step({ metrics: silenceMetrics, nowMs: 250, ringPos: 56000, sampleRate: sr, sensitivity: 4, pauseMs: 320 }),
    'none',
  );
  assert.equal(
    vad.step({ metrics: silenceMetrics, nowMs: 590, ringPos: 72000, sampleRate: sr, sensitivity: 4, pauseMs: 320 }),
    'speech_end',
  );
  assert.equal(vad.speaking, false);

  // Quiet warm male vocal speech (125Hz F0 + 460Hz/1300Hz formants) at ~0.003 RMS -> detected reliably
  const warmVoice = new Float32Array(frameLen);
  for (let i = 0; i < frameLen; i++) {
    warmVoice[i] =
      0.003 * Math.sin((2 * Math.PI * 125 * i) / sr) +
      0.0022 * Math.sin((2 * Math.PI * 460 * i) / sr) +
      0.0014 * Math.sin((2 * Math.PI * 1300 * i) / sr);
  }
  const warmMetrics = computeVocalFrameMetrics(warmVoice, sr, 4);
  assert.equal(warmMetrics.isVocal, true);

  assert.equal(
    shouldForwardLiveAudio({ rms: 0.0005, isVocal: false, isSpeakingOut: false, bargeIn: true }),
    true,
  );
  assert.equal(
    shouldForwardLiveAudio({ rms: 0.005, isVocal: true, isSpeakingOut: true, bargeIn: false }),
    false,
  );
  assert.equal(
    shouldForwardLiveAudio({ rms: 0.03, isVocal: true, isSpeakingOut: true, bargeIn: true }),
    true,
  );

  const fft = new Uint8Array(256);
  fft.fill(200, 0, 25);
  fft.fill(140, 25, 107);
  const bands = extractAudioBands(fft);
  assert.ok(bands.low > 0.7 && bands.mid > 0.5 && bands.energy > 0.45);
});

test('instanceGuard: confines workspace paths, protects secrets, blocks shell injection, and enforces permission modes', () => {
  const root = '/app/applet';
  assert.equal(resolveConfinedPath(root, 'src/App.tsx').ok, true);
  assert.equal(resolveConfinedPath(root, '.').ok, true);
  assert.equal(resolveConfinedPath(root, '../etc/passwd').ok, false);
  assert.equal(resolveConfinedPath(root, '/app/applet2/evil.ts').ok, false);
  assert.equal(resolveConfinedPath(root, '/etc/shadow').ok, false);
  assert.equal(resolveConfinedPath(root, 'src\0App.tsx').ok, false);

  assert.equal(isSensitiveSecretPath('.env'), true);
  assert.equal(isSensitiveSecretPath('.env.local'), true);
  assert.equal(isSensitiveSecretPath('.env.example'), false);
  assert.equal(isSensitiveSecretPath('.edith-env.json'), true);
  assert.equal(isSensitiveSecretPath('.edith-data/state.json'), true);
  assert.equal(isSensitiveSecretPath('certs/server.key'), true);
  assert.equal(isSensitiveSecretPath('src/server/tools.ts'), false);

  const okCmd = tokenizeSafeCommand('git status --short');
  assert.equal(okCmd.ok, true);
  if (okCmd.ok) {
    assert.equal(okCmd.program, 'git');
    assert.deepEqual(okCmd.args, ['status', '--short']);
  }
  const quoted = tokenizeSafeCommand('grep -n "hello world" src/App.tsx');
  assert.equal(quoted.ok, true);
  if (quoted.ok) {
    assert.deepEqual(quoted.args, ['-n', 'hello world', 'src/App.tsx']);
  }
  assert.equal(tokenizeSafeCommand('ls; rm -rf /').ok, false);
  assert.equal(tokenizeSafeCommand('cat file | wc -l').ok, false);
  assert.equal(tokenizeSafeCommand('echo $(whoami)').ok, false);
  assert.equal(tokenizeSafeCommand('bash -c id').ok, false);
  assert.equal(tokenizeSafeCommand('').ok, false);

  // ask_writes (default): reads immediate, writes/exec ask, delete always critical approval
  assert.equal(evaluateInstancePermission('instance_read_file', { path: 'README.md' }, DEFAULT_INSTANCE_POLICY).requiresApproval, false);
  assert.equal(evaluateInstancePermission('instance_write_file', { path: 'note.txt', content: 'hi' }, DEFAULT_INSTANCE_POLICY).requiresApproval, true);
  assert.equal(evaluateInstancePermission('instance_exec', { command: 'git status' }, DEFAULT_INSTANCE_POLICY).requiresApproval, true);
  assert.equal(evaluateInstancePermission('instance_delete_file', { path: 'tmp.txt' }, DEFAULT_INSTANCE_POLICY).requiresApproval, true);

  // ask_all: even reads wait for approval
  assert.equal(
    evaluateInstancePermission('instance_read_file', { path: 'README.md' }, { ...DEFAULT_INSTANCE_POLICY, mode: 'ask_all' }).requiresApproval,
    true,
  );

  // session grants unlock matching scope except delete
  const grantedPolicy = { ...DEFAULT_INSTANCE_POLICY, sessionGrants: ['instance_exec:git', 'instance_delete_file'] };
  assert.equal(evaluateInstancePermission('instance_exec', { command: 'git status' }, grantedPolicy).requiresApproval, false);
  assert.equal(evaluateInstancePermission('instance_exec', { command: 'npm test' }, grantedPolicy).requiresApproval, true);
  assert.equal(evaluateInstancePermission('instance_delete_file', { path: 'tmp.txt' }, grantedPolicy).requiresApproval, true);

  // disabled capability blocks outright
  assert.equal(
    evaluateInstancePermission('instance_exec', { command: 'node -v' }, { ...DEFAULT_INSTANCE_POLICY, allowShellExec: false }).blocked,
    true,
  );

  // shouldEnableActionTools recognizes skydive instance commands
  assert.equal(shouldEnableActionTools('List files in my instance workspace', BUILTIN_APPS), true);
  assert.equal(shouldEnableActionTools('Run git status with my permission', BUILTIN_APPS), true);
});
