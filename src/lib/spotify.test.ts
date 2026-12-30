import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldEnableActionTools } from './appsCatalog';
import {
  SPOTIFY_SCOPES,
  buildSpotifyAuthorizeUrl,
  buildSpotifySearchCandidates,
  clampSeekMs,
  clampVolume,
  computeProgressPercent,
  formatSpotifyApiError,
  formatTrackDuration,
  mapSpotifyPlaybackState,
  parseSpotifyUriOrUrl,
  parseSpotifyVoiceIntent,
  sanitizeExternalSpotifyUrl,
  shouldShowSpotifyMiniBar,
  validateSpotifyId,
} from './spotify';

test('spotify: ID and URI/URL validation blocks invalid or untrusted inputs', () => {
  assert.equal(validateSpotifyId('4uLU6hMCjMI75M1A2tKUQC'), '4uLU6hMCjMI75M1A2tKUQC');
  assert.equal(validateSpotifyId('../evil'), null);
  assert.equal(validateSpotifyId('short'), null);

  assert.deepEqual(parseSpotifyUriOrUrl('spotify:track:4uLU6hMCjMI75M1A2tKUQC'), {
    type: 'track',
    id: '4uLU6hMCjMI75M1A2tKUQC',
    uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC',
  });
  assert.deepEqual(
    parseSpotifyUriOrUrl('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc'),
    {
      type: 'playlist',
      id: '37i9dQZF1DXcBWIGoYBM5M',
      uri: 'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M',
    },
  );
  assert.deepEqual(
    parseSpotifyUriOrUrl('https://open.spotify.com/intl-en/track/4uLU6hMCjMI75M1A2tKUQC'),
    {
      type: 'track',
      id: '4uLU6hMCjMI75M1A2tKUQC',
      uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC',
    },
  );
  assert.equal(parseSpotifyUriOrUrl('https://evil.example/track/4uLU6hMCjMI75M1A2tKUQC'), null);
  assert.equal(parseSpotifyUriOrUrl('javascript:alert(1)'), null);
});

test('spotify: volume, seek, duration, and external URL sanitization', () => {
  assert.equal(clampVolume(145), 100);
  assert.equal(clampVolume(-12), 0);
  assert.equal(clampVolume(42.6), 43);

  assert.equal(clampSeekMs(-500, 180_000), 0);
  assert.equal(clampSeekMs(200_000, 180_000), 180_000);
  assert.equal(clampSeekMs(45_200, 180_000), 45_200);

  assert.equal(formatTrackDuration(0), '0:00');
  assert.equal(formatTrackDuration(185_000), '3:05');

  assert.equal(computeProgressPercent(50_000, 200_000), 25);
  assert.equal(computeProgressPercent(250_000, 200_000), 100);
  assert.equal(computeProgressPercent(-100, 200_000), 0);
  assert.equal(computeProgressPercent(50_000, 0), 0);

  assert.equal(shouldShowSpotifyMiniBar('/dashboard'), true);
  assert.equal(shouldShowSpotifyMiniBar('/instance'), true);
  assert.equal(shouldShowSpotifyMiniBar('/spotify'), false);
  assert.equal(shouldShowSpotifyMiniBar('/spotify/'), false);

  assert.equal(sanitizeExternalSpotifyUrl('https://i.scdn.co/image/abc123'), 'https://i.scdn.co/image/abc123');
  assert.equal(sanitizeExternalSpotifyUrl('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC'), 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC');
  assert.equal(sanitizeExternalSpotifyUrl('http://i.scdn.co/image/abc123'), null);
  assert.equal(sanitizeExternalSpotifyUrl('https://attacker.com/evil.png'), null);
});

test('spotify: playback state mapping normalizes track, device, and repeat state', () => {
  const mapped = mapSpotifyPlaybackState({
    is_playing: true,
    progress_ms: 61_000,
    shuffle_state: true,
    repeat_state: 'track',
    context: { uri: 'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M' },
    device: {
      id: 'dev123',
      name: 'MacBook Pro',
      type: 'Computer',
      is_active: true,
      is_restricted: false,
      volume_percent: 72,
    },
    item: {
      id: '0VjIjW4GlUZAMYd2vXMi3b',
      uri: 'spotify:track:0VjIjW4GlUZAMYd2vXMi3b',
      name: 'Blinding Lights',
      duration_ms: 200_000,
      artists: [{ name: 'The Weeknd' }],
      album: {
        name: 'After Hours',
        images: [{ url: 'https://i.scdn.co/image/cover123' }],
      },
      external_urls: { spotify: 'https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b' },
    },
  });

  assert.ok(mapped);
  assert.equal(mapped.isPlaying, true);
  assert.equal(mapped.shuffleState, true);
  assert.equal(mapped.repeatState, 'track');
  assert.equal(mapped.track?.name, 'Blinding Lights');
  assert.deepEqual(mapped.track?.artists, ['The Weeknd']);
  assert.equal(mapped.device?.volumePercent, 72);
  assert.equal(mapped.track?.albumArtUrl, 'https://i.scdn.co/image/cover123');
});

test('spotify: deterministic voice intent parser handles song controls', () => {
  assert.deepEqual(parseSpotifyVoiceIntent('Hey Edith, next song please!'), { action: 'next' });
  assert.deepEqual(parseSpotifyVoiceIntent('change the song'), { action: 'next' });
  assert.deepEqual(parseSpotifyVoiceIntent('previous track'), { action: 'previous' });
  assert.deepEqual(parseSpotifyVoiceIntent('pause music'), { action: 'pause' });
  assert.deepEqual(parseSpotifyVoiceIntent('resume spotify'), { action: 'resume' });
  assert.deepEqual(parseSpotifyVoiceIntent('what is playing?'), { action: 'now_playing' });
  assert.deepEqual(parseSpotifyVoiceIntent('set volume to 35%'), { action: 'volume_set', percent: 35 });
  assert.deepEqual(parseSpotifyVoiceIntent('volume up'), { action: 'volume_delta', delta: 15 });
  assert.deepEqual(parseSpotifyVoiceIntent('turn down the music'), { action: 'volume_delta', delta: -15 });
  assert.deepEqual(parseSpotifyVoiceIntent('mute spotify'), { action: 'mute' });
  assert.deepEqual(parseSpotifyVoiceIntent('turn shuffle on'), { action: 'shuffle', state: true });
  assert.deepEqual(parseSpotifyVoiceIntent('repeat track'), { action: 'repeat', state: 'track' });
  assert.deepEqual(parseSpotifyVoiceIntent('like this song'), { action: 'like_current' });
  assert.deepEqual(parseSpotifyVoiceIntent('play Starboy on Spotify'), { action: 'play_query', query: 'starboy' });
  assert.deepEqual(parseSpotifyVoiceIntent('Play Tu Hai Maya from Ithaa.'), { action: 'play_query', query: 'tu hai maya from ithaa' });
  assert.deepEqual(parseSpotifyVoiceIntent('Spotify play Khamma'), { action: 'play_query', query: 'khamma' });
  assert.deepEqual(parseSpotifyVoiceIntent('spotify pause'), { action: 'pause' });
  assert.deepEqual(parseSpotifyVoiceIntent('skip this song'), { action: 'next' });
  assert.deepEqual(parseSpotifyVoiceIntent('turn on shuffle'), { action: 'shuffle', state: true });
  assert.deepEqual(parseSpotifyVoiceIntent('add Khamma to my queue'), { action: 'queue_query', query: 'khamma' });
  assert.deepEqual(parseSpotifyVoiceIntent('queue Midnight City'), { action: 'queue_query', query: 'midnight city' });
  assert.equal(parseSpotifyVoiceIntent('tell me a joke about Beethoven'), null);
});

test('spotify: PKCE authorize URL, error formatting, and action tool routing', () => {
  const url = buildSpotifyAuthorizeUrl({
    clientId: 'cid123',
    redirectUri: 'https://app.example.run.app/auth/callback',
    state: 'st123',
    codeChallenge: 'cc456',
    showDialog: true,
  });
  const parsed = new URL(url);
  assert.equal(parsed.origin, 'https://accounts.spotify.com');
  assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(parsed.searchParams.get('code_challenge'), 'cc456');
  assert.equal(parsed.searchParams.get('state'), 'st123');
  assert.ok(parsed.searchParams.get('scope')?.includes(SPOTIFY_SCOPES[0]));

  assert.match(formatSpotifyApiError(401, '{}'), /expired|invalid/i);
  assert.match(formatSpotifyApiError(403, JSON.stringify({ error: { reason: 'PREMIUM_REQUIRED' } })), /Premium/i);
  assert.match(formatSpotifyApiError(404, JSON.stringify({ error: { reason: 'NO_ACTIVE_DEVICE' } })), /active Spotify device/i);
  assert.match(formatSpotifyApiError(429, '{}'), /rate limit/i);

  assert.equal(shouldEnableActionTools('Skip to the next song on Spotify'), true);
  assert.equal(shouldEnableActionTools('Create a chill coding playlist'), true);
  assert.equal(shouldEnableActionTools('Turn up the volume'), true);

  assert.deepEqual(buildSpotifySearchCandidates('Tu Hai Maya from Ithaa'), [
    'Tu Hai Maya Ithaa',
    'Tu Hai Maya',
  ]);
  assert.deepEqual(buildSpotifySearchCandidates('Blinding Lights by The Weeknd on Spotify'), [
    'Blinding Lights The Weeknd',
    'Blinding Lights',
  ]);
  assert.deepEqual(buildSpotifySearchCandidates('Tu Hai Maya'), ['Tu Hai Maya']);
});
