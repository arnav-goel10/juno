// RealtimeLink: WebRTC connection to the OpenAI Realtime API.
// Emits typed events via on(type, cb):
//   connection {state, attempt?}     idle | connecting | connected | reconnecting | failed
//   state      {state, hearing}      idle | listening | thinking | speaking | operating
//   mic        {enabled}
//   user:pending    {itemId}
//   user:delta      {itemId, delta}
//   user:transcript {itemId, text}
//   assistant:delta {itemId, delta}
//   assistant:done  {itemId, text}
//   tool:start {callId, name, args, startedAt}
//   tool:end   {callId, name, ok, output, ms}
//   error      {message, kind, fatal, code?}
//
// No new public events are emitted. Protocol notes:
// - Function calls are executed only from non-cancelled response.done output (or the
//   matching already-streamed function_call_arguments.done metadata as a fallback).
// - Every executed call_id gets exactly one function_call_output; each completed batch
//   queues exactly one response.create after all of its tools finish.
// - response.create is never sent while a server response is active or another create is
//   in flight; queued creates flush on response.done / response.cancelled.

const CALLS_URL = 'https://api.openai.com/v1/realtime/calls';
const MAX_RETRIES = 6;
const CONNECT_TIMEOUT_MS = 12000;
const SESSION_REFRESH_MS = 50 * 60 * 1000;
const SESSION_HARD_REFRESH_MS = 58 * 60 * 1000;
const SESSION_REFRESH_CHECK_MS = 30 * 1000;

class SessionError extends Error {
  constructor(message, retryable) {
    super(message);
    this.kind = 'session';
    this.retryable = retryable;
  }
}

function isConfigError(msg) {
  return /api[_ ]?key|OPENAI_API_KEY|401|unauthori[sz]ed|invalid.*key|missing/i.test(String(msg || ''));
}

function isSessionExpiry(msg) {
  return /session.*(expired|closed|not found|no longer valid)|(expired|closed|not found).*session/i.test(String(msg || ''));
}

export class RealtimeLink {
  constructor(bridge) {
    this.juno = bridge;
    this.handlers = new Map();
    this.connection = 'idle';
    this.state = 'idle';
    this.micEnabled = false;
    this.wantMic = true;
    this.awaitTimer = null;

    this.pc = null;
    this.dc = null;
    this.stream = null;
    this.micTrack = null;
    this.audioEl = null;
    this.audioCtx = null;
    this.micAnalyser = null;
    this.micSource = null;
    this.outAnalyser = null;
    this.outSource = null;
    this.buf = new Float32Array(1024);

    this.gen = 0;
    this.wantConnected = false;
    this.retry = 0;
    this.retryTimer = null;
    this.discoTimer = null;
    this.sessionTimer = null;
    this.sessionStartedAt = 0;
    this.connecting = null;

    this.toolChain = Promise.resolve();
    this.handledCalls = new Set();
    this.itemNames = new Map();
    this.activeTools = 0;
    this.pendingFollowups = 0;
    this.hearing = false;
    this.awaiting = false;
    this.responseActive = false;
    this.activeResponseId = null;
    this.assistantAudio = false;

    this.callsByResponse = new Map();
    this.toolBatches = new Map();
    this.batchSeq = 0;
    this.responseQueue = [];
    this.inflightResponseCreate = null;
    this.responseCreateSeq = 0;
    this.assistantParts = new Map();
    this.assistantFinalized = new Set();
    this.lastNarrateAt = 0;
    this.narrateActive = false;
    // Live narration: while a long tool drives the Mac, Juno says what it is doing in a few words.
    try {
      bridge?.onEvent?.((evt) => {
        if (evt && evt.type === 'tool:progress' && evt.text && !evt.kind) this.narrate(evt.text, evt.tool);
      });
    } catch { /* narration is optional */ }
  }

  narrate(text, tool) {
    if (!/^(operate_computer|guide_me)$/.test(String(tool || ''))) return false;
    const now = Date.now();
    if (now - this.lastNarrateAt < 11000) return false;
    if (!this.connected || this.hearing || this.awaiting || this.assistantAudio || this.responseActive || this.narrateActive) return false;
    if (this.inflightResponseCreate || this.responseQueue.length) return false;
    this.lastNarrateAt = now;
    const clean = String(text).replace(/\s*·\s*step \d+$/i, '').slice(0, 160);
    this.responseCreateSeq += 1;
    this.responseQueue.push({
      key: `narrate:${this.responseCreateSeq}`,
      meta: { kind: 'narrate' },
      eventId: `juno-narrate-${now.toString(36)}-${this.responseCreateSeq}`,
      response: {
        conversation: 'none',
        metadata: { juno: 'narrate' },
        tool_choice: 'none',
        output_modalities: ['audio'],
        instructions: `You are mid-task, driving the user's Mac. Say ONE short casual progress line, 3 to 7 words, present tense, in your usual voice, specific to what is on screen (name the app, page or item). Never start with "I am checking" or "I'm checking"; vary your wording. No questions, no greetings, no tool talk. What is happening right now: ${clean}`,
      },
    });
    this._flushResponseQueue();
    return true;
  }

  on(type, cb) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type).add(cb);
    return () => this.handlers.get(type)?.delete(cb);
  }

  emit(type, detail = {}) {
    for (const key of [type, '*']) {
      const set = this.handlers.get(key);
      if (!set) continue;
      for (const cb of set) {
        try { cb({ type, ...detail }); } catch (err) { console.error('[juno] handler', err); }
      }
    }
  }

  // ---------- public API ----------

  get connected() {
    return this.connection === 'connected';
  }

  async connect({ mic = true } = {}) {
    this.wantConnected = true;
    this.wantMic = !!mic;
    clearTimeout(this.retryTimer);
    if (this.connected) {
      if (mic) this.setMic(true);
      return true;
    }
    if (this.connecting) return this.connecting;
    this.connecting = this._connect().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  async toggleMic() {
    if (this.connection === 'idle' || this.connection === 'failed') {
      await this.connect({ mic: true });
      return this.micEnabled;
    }
    this.setMic(!this.micEnabled);
    return this.micEnabled;
  }

  setMic(on) {
    if (on && !this.micTrack && this.stream === null && this.connection !== 'connecting' && this.connection !== 'reconnecting') {
      this.emit('error', { message: 'Microphone is unavailable. Check System Settings > Privacy > Microphone.', kind: 'mic', fatal: false });
      on = false;
    }
    this.micEnabled = !!on;
    this.wantMic = this.micEnabled;
    if (this.micTrack) this.micTrack.enabled = this.micEnabled;
    this.emit('mic', { enabled: this.micEnabled });
    this._recompute();
  }

  async sendText(text) {
    const clean = String(text || '').trim();
    if (!clean) return false;
    if (!this.connected) {
      const ok = await this.connect({ mic: this.micEnabled || this.wantMic });
      if (!ok) return false;
    }
    const sent = this._send({
      type: 'conversation.item.create',
      item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: clean }] },
    });
    if (!sent) return false;
    this._enqueueResponseCreate(null, { kind: 'text' });
    this._setAwaiting(true);
    this._recompute();
    return true;
  }

  close() {
    this.wantConnected = false;
    this.wantMic = false;
    clearTimeout(this.retryTimer);
    this._teardown();
    this._stopMic();
    this._setConnection('idle');
  }

  micLevel() {
    if (!this.micEnabled || !this.micAnalyser) return 0;
    return this._level(this.micAnalyser);
  }

  outputLevel() {
    if (!this.outAnalyser) return 0;
    return this._level(this.outAnalyser);
  }

  // ---------- connection ----------

  async _connect() {
    const gen = ++this.gen;
    this._setConnection(this.retry > 0 ? 'reconnecting' : 'connecting', { attempt: this.retry });
    let established = false;
    let failOpen = null;

    const peerFailed = (reason) => {
      if (gen !== this.gen) return;
      if (!established) {
        if (failOpen) failOpen(new Error(reason));
      } else {
        this._drop(reason);
      }
    };

    try {
      this._ensureAudioCtx();
      const session = await this.juno.getSession();
      if (gen !== this.gen) return false;
      if (!session || !session.ok) {
        const msg = (session && session.error) || 'Could not create a realtime session.';
        throw new SessionError(msg, !isConfigError(msg));
      }

      const stream = await this._ensureMic();
      if (gen !== this.gen) {
        if (!this.wantConnected) this._stopMic();
        return false;
      }

      const pc = new RTCPeerConnection();
      this.pc = pc;
      pc.ontrack = (e) => {
        if (gen !== this.gen) return;
        this._attachRemote(e.streams[0] || new MediaStream([e.track]));
      };
      if (stream && this.micTrack) {
        pc.addTrack(this.micTrack, stream);
      } else {
        pc.addTransceiver('audio', { direction: 'recvonly' });
      }
      pc.onconnectionstatechange = () => {
        if (gen !== this.gen) return;
        const s = pc.connectionState;
        if (s === 'failed') peerFailed('Connection failed');
        else if (s === 'disconnected') {
          clearTimeout(this.discoTimer);
          this.discoTimer = setTimeout(() => {
            if (gen === this.gen && pc.connectionState === 'disconnected') peerFailed('Connection lost');
          }, 3500);
        } else if (s === 'connected') {
          clearTimeout(this.discoTimer);
        }
      };
      pc.oniceconnectionstatechange = () => {
        if (gen !== this.gen) return;
        if (pc.iceConnectionState === 'failed') peerFailed('ICE connection failed');
      };

      const dc = pc.createDataChannel('oai-events');
      this.dc = dc;
      const opened = new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            reject(new Error('Timed out opening the data channel'));
          }
        }, CONNECT_TIMEOUT_MS);
        const finish = (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (err) reject(err);
          else resolve();
        };
        failOpen = finish;
        dc.addEventListener('open', () => finish(), { once: true });
      });
      opened.catch(() => {});
      dc.onerror = () => {
        if (gen === this.gen && !established && failOpen) failOpen(new Error('Data channel error'));
      };
      dc.onclose = () => {
        if (gen !== this.gen) return;
        if (!established) {
          if (failOpen) failOpen(new Error('Data channel closed during connect'));
        } else if (this.wantConnected) {
          this._drop('Channel closed');
        }
      };
      dc.onmessage = (e) => {
        if (gen !== this.gen) return;
        let ev;
        try { ev = JSON.parse(e.data); } catch { return; }
        this._onServerEvent(ev, gen);
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const controller = new AbortController();
      const fetchTimer = setTimeout(() => controller.abort(new Error('Timed out creating the realtime call')), CONNECT_TIMEOUT_MS);
      let res;
      try {
        res = await fetch(CALLS_URL, {
          method: 'POST',
          body: offer.sdp,
          signal: controller.signal,
          headers: { Authorization: `Bearer ${session.value}`, 'Content-Type': 'application/sdp' },
        });
      } finally {
        clearTimeout(fetchTimer);
      }
      if (gen !== this.gen) return false;
      if (!res.ok) {
        let detail = '';
        try { detail = (await res.text()).slice(0, 200); } catch { /* ignore */ }
        const msg = `Realtime call failed (${res.status}) ${detail}`.trim();
        const retryable = res.status >= 500 || res.status === 429 || res.status === 408 || res.status === 401 || res.status === 403;
        throw new SessionError(msg, retryable);
      }
      const answer = await res.text();
      await pc.setRemoteDescription({ type: 'answer', sdp: answer });
      await opened;
      if (gen !== this.gen) return false;

      established = true;
      this.retry = 0;
      this.sessionStartedAt = Date.now();
      this._scheduleSessionRefresh(gen);
      this._setConnection('connected');
      if (this.micTrack) {
        this.micEnabled = !!this.wantMic;
        this.micTrack.enabled = this.micEnabled;
      } else {
        this.micEnabled = false;
      }
      this.emit('mic', { enabled: this.micEnabled });
      this._flushResponseQueue();
      this._recompute();
      return true;
    } catch (err) {
      if (gen !== this.gen) return false;
      this._teardown();
      const normalized = err && err.name === 'AbortError' ? new Error('Timed out creating the realtime call') : err;
      const retryable = normalized instanceof SessionError ? normalized.retryable : true;
      const kind = normalized instanceof SessionError && !normalized.retryable ? 'session' : 'network';
      if (!retryable) {
        this.wantConnected = false;
        this.retry = 0;
        this._stopMic();
        this._setConnection('failed');
        this.emit('error', { message: normalized.message || String(normalized), kind, fatal: true });
        return false;
      }
      this.emit('error', { message: normalized.message || String(normalized), kind, fatal: false });
      this._scheduleRetry();
      return false;
    }
  }

  _drop(reason, kind = 'network') {
    if (!this.wantConnected) return;
    this._teardown();
    this.emit('error', { message: reason, kind, fatal: false });
    this._scheduleRetry();
  }

  _scheduleRetry() {
    if (!this.wantConnected) return;
    if (this.retry >= MAX_RETRIES) {
      this.retry = 0;
      this.wantConnected = false;
      this._stopMic();
      this._setConnection('failed');
      this.emit('error', { message: 'Could not reach OpenAI. Check your network and try again.', kind: 'network', fatal: true });
      return;
    }
    this.retry += 1;
    const wait = Math.min(8000, 700 * 2 ** (this.retry - 1));
    this._setConnection('reconnecting', { attempt: this.retry });
    clearTimeout(this.retryTimer);
    const attempt = () => {
      if (!this.wantConnected) return;
      if (this.connecting) {
        this.retryTimer = setTimeout(attempt, 250);
        return;
      }
      this.connecting = this._connect().finally(() => { this.connecting = null; });
    };
    this.retryTimer = setTimeout(attempt, wait);
  }

  _scheduleSessionRefresh(gen) {
    clearTimeout(this.sessionTimer);
    this.sessionTimer = setTimeout(() => this._refreshSession(gen), SESSION_REFRESH_MS);
  }

  _refreshSession(gen) {
    if (gen !== this.gen || !this.wantConnected || !this.connected) return;
    const busy = this.responseActive || this.inflightResponseCreate || this.activeTools > 0 || this.toolBatches.size > 0 || this.hearing;
    const age = Date.now() - this.sessionStartedAt;
    if (busy && age < SESSION_HARD_REFRESH_MS) {
      this.sessionTimer = setTimeout(() => this._refreshSession(gen), SESSION_REFRESH_CHECK_MS);
      return;
    }
    this._drop('Realtime session time limit reached', 'session');
  }

  _teardown() {
    this.gen += 1;
    this.narrateActive = false;
    clearTimeout(this.discoTimer);
    clearTimeout(this.sessionTimer);
    try { this.dc?.close(); } catch { /* ignore */ }
    try { this.pc?.close(); } catch { /* ignore */ }
    this.dc = null;
    this.pc = null;
    if (this.outSource) {
      try { this.outSource.disconnect(); } catch { /* ignore */ }
    }
    if (this.outAnalyser) {
      try { this.outAnalyser.disconnect(); } catch { /* ignore */ }
    }
    this.outSource = null;
    this.outAnalyser = null;
    if (this.audioEl) {
      try { this.audioEl.pause(); } catch { /* ignore */ }
      this.audioEl.srcObject = null;
    }
    this.hearing = false;
    this._setAwaiting(false);
    this._finalizeAssistantTranscripts();
    this.responseActive = false;
    this.activeResponseId = null;
    this.assistantAudio = false;
    this.pendingFollowups = 0;
    this.callsByResponse.clear();
    this.toolBatches.clear();
    this.responseQueue.length = 0;
    this.inflightResponseCreate = null;
    this.assistantParts.clear();
    this.assistantFinalized.clear();
    this._recompute();
  }

  _setConnection(state, extra = {}) {
    this.connection = state;
    this.emit('connection', { state, ...extra });
    this._recompute();
  }

  // ---------- audio ----------

  _ensureAudioCtx() {
    if (!this.audioCtx) {
      try { this.audioCtx = new AudioContext(); } catch { this.audioCtx = null; }
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') this.audioCtx.resume().catch(() => {});
    return this.audioCtx;
  }

  _disconnectMicNodes() {
    if (this.micSource) {
      try { this.micSource.disconnect(); } catch { /* ignore */ }
    }
    if (this.micAnalyser) {
      try { this.micAnalyser.disconnect(); } catch { /* ignore */ }
    }
    this.micSource = null;
    this.micAnalyser = null;
  }

  _stopMic() {
    if (this.stream) {
      for (const t of this.stream.getTracks()) {
        try { t.stop(); } catch { /* ignore */ }
      }
    }
    this.stream = null;
    this.micTrack = null;
    this._disconnectMicNodes();
    if (this.micEnabled) {
      this.micEnabled = false;
      this.emit('mic', { enabled: false });
    }
  }

  async _ensureMic() {
    if (this.stream && this.micTrack && this.micTrack.readyState === 'live') return this.stream;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (this.stream && this.stream !== stream) {
        for (const t of this.stream.getTracks()) {
          try { t.stop(); } catch { /* ignore */ }
        }
      }
      this._disconnectMicNodes();
      this.stream = stream;
      this.micTrack = stream.getAudioTracks()[0] || null;
      if (this.micTrack) this.micTrack.enabled = false;
      const ctx = this._ensureAudioCtx();
      if (ctx) {
        const src = ctx.createMediaStreamSource(stream);
        const an = ctx.createAnalyser();
        an.fftSize = 1024;
        an.smoothingTimeConstant = 0.6;
        src.connect(an);
        this.micSource = src;
        this.micAnalyser = an;
      }
      return stream;
    } catch {
      this.stream = null;
      this.micTrack = null;
      this._disconnectMicNodes();
      this.emit('error', {
        message: 'Microphone access was denied. You can still type to Juno.',
        kind: 'mic',
        fatal: false,
      });
      return null;
    }
  }

  _attachRemote(stream) {
    if (!this.audioEl) {
      this.audioEl = document.createElement('audio');
      this.audioEl.autoplay = true;
      this.audioEl.hidden = true;
      document.body.appendChild(this.audioEl);
    }
    this.audioEl.srcObject = stream;
    this.audioEl.play().catch(() => {});
    // Recording mode: save Juno's voice to ~/.juno/recordings so it can be merged into a screen recording.
    try {
      if (this.juno && this.juno.recordMode && typeof MediaRecorder !== 'undefined') {
        if (this.voiceRec && this.voiceRec.state !== 'inactive') this.voiceRec.stop();
        const start = Date.now();
        const rec = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
        rec.ondataavailable = async (ev) => { if (ev.data && ev.data.size) this.juno.audioChunk(start, await ev.data.arrayBuffer()); };
        rec.start(1000);
        this.voiceRec = rec;
      }
    } catch (err) { console.warn('[juno] voice recorder', err); }
    const ctx = this._ensureAudioCtx();
    if (!ctx) return;
    try {
      if (this.outSource) this.outSource.disconnect();
      if (this.outAnalyser) this.outAnalyser.disconnect();
      const src = ctx.createMediaStreamSource(stream);
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      an.smoothingTimeConstant = 0.55;
      src.connect(an);
      this.outSource = src;
      this.outAnalyser = an;
    } catch { /* analyser is cosmetic */ }
  }

  _level(an) {
    const buf = this.buf.length === an.fftSize ? this.buf : (this.buf = new Float32Array(an.fftSize));
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    return Math.max(0, Math.min(1, Math.sqrt(rms) * 1.9 - 0.12));
  }

  // ---------- protocol ----------

  _send(obj) {
    const dc = this.dc;
    if (!dc || dc.readyState !== 'open') return false;
    try {
      dc.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  _onServerEvent(ev, gen) {
    if (gen !== this.gen) return;
    switch (ev.type) {
      case 'session.closed':
        if (ev.reason === 'expired' || ev.reason === 'remote_hangup' || ev.reason === 'connection_lost') {
          this._drop(`Realtime session ${ev.reason || 'closed'}`, 'session');
        }
        break;
      case 'input_audio_buffer.speech_started':
        this.hearing = true;
        if (this.assistantAudio) this._finalizeAssistantTranscripts();
        break;
      case 'input_audio_buffer.speech_stopped':
        this.hearing = false;
        this._setAwaiting(true);
        break;
      case 'input_audio_buffer.committed':
        if (ev.item_id) this.emit('user:pending', { itemId: ev.item_id });
        break;
      case 'conversation.item.input_audio_transcription.delta':
        this.emit('user:delta', { itemId: ev.item_id, delta: ev.delta || '' });
        break;
      case 'conversation.item.input_audio_transcription.completed':
        if (!(ev.transcript || '').trim() && !this.responseActive) this._setAwaiting(false);
        this.emit('user:transcript', { itemId: ev.item_id, text: (ev.transcript || '').trim() });
        try { this.juno?.trace?.({ kind: 'user', text: (ev.transcript || '').trim() }); } catch { /* ignore */ }
        break;
      case 'conversation.item.input_audio_transcription.failed':
        this.emit('user:transcript', { itemId: ev.item_id, text: '' });
        break;
      case 'response.created': {
        if (ev.response && ev.response.metadata && ev.response.metadata.juno === 'narrate') {
          // Out-of-band narration: never let it take over the in-band response bookkeeping.
          this.narrateActive = true;
          if (this.inflightResponseCreate && this.inflightResponseCreate.meta && this.inflightResponseCreate.meta.kind === 'narrate') this.inflightResponseCreate = null;
          break;
        }
        const rid = (ev.response && ev.response.id) || ev.response_id || null;
        this.responseActive = true;
        this.activeResponseId = rid;
        if (this.inflightResponseCreate) this.inflightResponseCreate.accepted = true;
        this._setAwaiting(false);
        break;
      }
      case 'response.output_item.added':
      case 'response.output_item.done':
        if (ev.item && ev.item.type === 'function_call') {
          this._rememberCall({
            responseId: ev.response_id,
            itemId: ev.item.id,
            callId: ev.item.call_id,
            name: ev.item.name,
            rawArgs: ev.item.arguments,
            status: ev.item.status,
          });
        }
        break;
      case 'response.output_audio_transcript.delta':
      case 'response.audio_transcript.delta':
      case 'response.output_text.delta':
      case 'response.text.delta': {
        const key = ev.item_id || '_';
        if (!this.assistantFinalized.has(key)) {
          const delta = ev.delta || '';
          this.assistantParts.set(key, (this.assistantParts.get(key) || '') + delta);
          this.emit('assistant:delta', { itemId: ev.item_id, delta });
        }
        break;
      }
      case 'response.output_audio_transcript.done':
      case 'response.audio_transcript.done':
      case 'response.output_text.done':
      case 'response.text.done': {
        const key = ev.item_id || '_';
        if (!this.assistantFinalized.has(key)) {
          const text = ev.transcript || ev.text || this.assistantParts.get(key) || '';
          this._markAssistantFinalized(key);
          this.emit('assistant:done', { itemId: ev.item_id, text });
          try { this.juno?.trace?.({ kind: 'juno', text }); } catch { /* ignore */ }
        }
        break;
      }
      case 'output_audio_buffer.started':
        this.assistantAudio = true;
        break;
      case 'output_audio_buffer.stopped':
      case 'output_audio_buffer.cleared':
        this.assistantAudio = false;
        break;
      case 'response.function_call_arguments.done':
        this._rememberCall({
          responseId: ev.response_id,
          itemId: ev.item_id,
          callId: ev.call_id,
          name: ev.name,
          rawArgs: ev.arguments,
        });
        break;
      case 'response.done':
        if (ev.response && ev.response.metadata && ev.response.metadata.juno === 'narrate') {
          this.narrateActive = false;
          if (this.responseActive && !this.activeResponseId) this.responseActive = false;
          this._flushResponseQueue();
          break;
        }
        this._finishResponse(ev.response || {}, gen);
        break;
      case 'response.cancelled':
        this._finishResponse({ id: ev.response_id || (ev.response && ev.response.id), status: 'cancelled', output: [] }, gen);
        break;
      case 'error':
        this._handleProtocolError(ev, gen);
        break;
      default:
        break;
    }
    this._recompute();
  }

  _rememberCall({ responseId, itemId, callId, name, rawArgs, status }) {
    if (!callId) return;
    const rid = responseId || '_';
    if (!this.callsByResponse.has(rid)) this.callsByResponse.set(rid, new Map());
    const calls = this.callsByResponse.get(rid);
    const old = calls.get(callId) || {};
    calls.set(callId, {
      callId,
      itemId: itemId || old.itemId,
      name: name || old.name,
      rawArgs: rawArgs != null && rawArgs !== '' ? rawArgs : old.rawArgs,
      status: status || old.status,
      responseId: rid,
    });
    if (itemId && name) this.itemNames.set(itemId, name);
    if (callId && name) this.itemNames.set(callId, name);
  }

  _finishResponse(response, gen) {
    const rid = response.id || null;

    if (!this.responseActive && this.inflightResponseCreate && !this.inflightResponseCreate.accepted) return;
    if (this.responseActive && rid && this.activeResponseId && rid !== this.activeResponseId) return;

    this.responseActive = false;
    this.activeResponseId = null;
    if (this.inflightResponseCreate && this.inflightResponseCreate.accepted) this.inflightResponseCreate = null;

    const status = response.status || 'completed';
    const ridKey = rid || '_';
    if (status === 'failed' || status === 'incomplete') {
      const d = (response.status_details && (response.status_details.error || response.status_details)) || {};
      try { this.juno?.trace?.({ kind: 'response_' + status, details: response.status_details || null }); } catch { /* ignore */ }
      if (status === 'failed') this.emit('error', { message: d.message || 'Juno lost that reply. Say it again.', kind: 'server', fatal: false, code: d.code });
    }
    if (status === 'cancelled' || status === 'failed') {
      this.callsByResponse.delete(ridKey);
      this.callsByResponse.delete('_');
      this._flushResponseQueue();
      this._recompute();
      return;
    }

    this._scheduleFunctionCalls(response, ridKey, gen);
    this._flushResponseQueue();
    this._recompute();
  }

  _queueCall(call, gen) {
    if (!call || !call.callId || this.handledCalls.has(call.callId)) return;
    const rid = call.responseId || '_';
    this._scheduleFunctionCalls({
      id: rid,
      status: 'completed',
      output: [{
        type: 'function_call',
        id: call.itemId,
        call_id: call.callId,
        name: call.name,
        arguments: call.rawArgs != null ? call.rawArgs : call.arguments,
        status: 'completed',
      }],
    }, rid, gen);
  }

  _onResponseDone(response, gen) {
    this._finishResponse(response || {}, gen);
  }

  _scheduleFunctionCalls(response, rid, gen) {
    const calls = new Map();
    const addCall = (item) => {
      if (!item || !item.call_id && !item.callId) return;
      const callId = item.call_id || item.callId;
      const old = calls.get(callId) || {};
      const rawArgs = item.rawArgs != null ? item.rawArgs : item.arguments;
      calls.set(callId, {
        callId,
        itemId: item.itemId || item.id || old.itemId,
        name: item.name || old.name || this.itemNames.get(item.id) || this.itemNames.get(callId),
        rawArgs: rawArgs != null && rawArgs !== '' ? rawArgs : old.rawArgs,
        status: item.status || old.status,
        responseId: rid,
      });
    };

    for (const item of response.output || []) {
      if (item && item.type === 'function_call') addCall(item);
    }
    const tracked = this.callsByResponse.get(rid);
    if (tracked) for (const call of tracked.values()) addCall(call);
    if (rid !== '_') {
      const untracked = this.callsByResponse.get('_');
      if (untracked) for (const call of untracked.values()) addCall(call);
    }
    this.callsByResponse.delete(rid);
    this.callsByResponse.delete('_');

    const executable = [...calls.values()].filter((call) => (
      call.callId &&
      !this.handledCalls.has(call.callId)
    ));
    if (!executable.length) return;

    const batch = {
      id: `${rid || 'response'}:${++this.batchSeq}`,
      responseId: rid,
      remaining: 0,
      followupQueued: false,
      done: false,
    };
    this.toolBatches.set(batch.id, batch);
    for (const call of executable) {
      this.handledCalls.add(call.callId);
      batch.remaining += 1;
      this.toolChain = this.toolChain.then(() => this._runCall(call, gen, batch)).catch(() => {});
    }
    this.pendingFollowups = this.toolBatches.size;
  }

  async _runCall({ callId, name, rawArgs }, gen, batch) {
    if (gen !== this.gen) {
      this._finishBatchCall(batch, gen);
      return;
    }

    let args = {};
    let parseError = null;
    try {
      args = typeof rawArgs === 'string' ? (rawArgs ? JSON.parse(rawArgs) : {}) : (rawArgs || {});
    } catch (err) {
      parseError = err;
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
    const toolName = name || 'unknown_tool';
    const startedAt = performance.now();
    let ok = false;
    let output = 'Tool failed.';
    this.activeTools += 1;
    this._recompute();
    this.emit('tool:start', { callId, name: toolName, args, startedAt });

    try {
      let result;
      if (parseError) {
        result = { ok: false, output: `Tool error: invalid arguments JSON: ${parseError.message}` };
      } else {
        try {
          result = await this.juno.runTool(toolName, args);
        } catch (err) {
          result = { ok: false, output: `Tool error: ${err && err.message ? err.message : String(err)}` };
        }
      }
      ok = !!(result && result.ok);
      if (result && typeof result.output === 'string') output = result.output;
      else {
        const printable = result && typeof result === 'object' ? { ...result } : result;
        if (printable && typeof printable === 'object') delete printable.image;
        try { output = JSON.stringify(printable ?? { ok: false, error: 'empty tool result' }); }
        catch { output = String(printable ?? ''); }
      }
      if (!output) output = ok ? 'Done.' : 'Tool failed.';
      if (output.length > 6000) output = `${output.slice(0, 5900)}\n…(truncated)`;
    } catch (err) {
      ok = false;
      output = `Tool error: ${err && err.message ? err.message : String(err)}`;
    } finally {
      this.activeTools = Math.max(0, this.activeTools - 1);
      this.emit('tool:end', { callId, name: toolName, ok, output, ms: performance.now() - startedAt });
      if (gen === this.gen) {
        this._send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output } });
      }
      this._finishBatchCall(batch, gen);
      this._recompute();
    }
  }

  _finishBatchCall(batch, gen) {
    if (!batch || batch.done || !this.toolBatches.has(batch.id)) return;
    batch.remaining = Math.max(0, batch.remaining - 1);
    if (batch.remaining > 0) return;
    batch.done = true;
    this.toolBatches.delete(batch.id);
    this.pendingFollowups = this.toolBatches.size;
    if (gen === this.gen && !batch.followupQueued) {
      batch.followupQueued = true;
      this._enqueueResponseCreate(`tool-followup:${batch.id}`, { kind: 'tool', responseId: batch.responseId });
    }
  }

  _enqueueResponseCreate(key, meta = {}) {
    if (key) {
      const queued = this.responseQueue.some((req) => req.key === key);
      const inflight = this.inflightResponseCreate && this.inflightResponseCreate.key === key;
      if (queued || inflight) return false;
    }
    this.responseCreateSeq += 1;
    this.responseQueue.push({
      key,
      meta,
      eventId: `juno-response-${Date.now().toString(36)}-${this.responseCreateSeq}`,
    });
    this._flushResponseQueue();
    return true;
  }

  _flushResponseQueue() {
    if (!this.responseQueue.length) return;
    if (!this.connected || !this.dc || this.dc.readyState !== 'open') return;
    if (this.responseActive || this.inflightResponseCreate || this.narrateActive) return;
    const req = this.responseQueue.shift();
    req.accepted = false;
    const sent = this._send(req.response ? { type: 'response.create', event_id: req.eventId, response: req.response } : { type: 'response.create', event_id: req.eventId });
    if (!sent) {
      this.responseQueue.unshift(req);
      return;
    }
    this.inflightResponseCreate = req;
    this._recompute();
  }

  _handleProtocolError(ev, gen) {
    const e = ev.error || {};
    const code = e.code || '';
    const message = e.message || 'Realtime error';
    const clientEventId = e.event_id || ev.client_event_id || null;

    if (clientEventId && this.inflightResponseCreate && clientEventId === this.inflightResponseCreate.eventId) {
      const req = this.inflightResponseCreate;
      this.inflightResponseCreate = null;
      if (code === 'conversation_already_has_active_response') {
        req.accepted = false;
        this.responseActive = true;
        this.responseQueue.unshift(req);
        this._recompute();
        return;
      }
      this._flushResponseQueue();
    }

    if (code === 'response_cancel_not_active' || code === 'conversation_already_has_active_response') return;
    if (code === 'response_cancelled' || /response.*cancelled/i.test(message)) {
      this.responseActive = false;
      this.activeResponseId = null;
      this._flushResponseQueue();
      return;
    }
    if (isSessionExpiry(`${code} ${e.type || ''} ${message}`)) {
      if (gen === this.gen) this._drop('Realtime session expired', 'session');
      return;
    }
    this.emit('error', { message, kind: 'server', fatal: false, code });
  }

  _markAssistantFinalized(key) {
    this.assistantParts.delete(key);
    this.assistantFinalized.add(key);
    if (this.assistantFinalized.size > 200) {
      const first = this.assistantFinalized.values().next().value;
      this.assistantFinalized.delete(first);
    }
  }

  _finalizeAssistantTranscripts() {
    for (const [key, text] of this.assistantParts) {
      if (this.assistantFinalized.has(key)) continue;
      this._markAssistantFinalized(key);
      this.emit('assistant:done', { itemId: key === '_' ? undefined : key, text });
    }
    this.assistantParts.clear();
  }

  _setAwaiting(on) {
    this.awaiting = on;
    clearTimeout(this.awaitTimer);
    if (on) {
      this.awaitTimer = setTimeout(() => { this.awaiting = false; this._recompute(); }, 12000);
    }
  }

  _recompute() {
    let s;
    if (this.hearing && this.assistantAudio) s = 'listening';
    else if (this.activeTools > 0) s = 'operating';
    else if (this.hearing) s = 'listening';
    else if (this.assistantAudio) s = 'speaking';
    else if (this.connected && (
      this.responseActive ||
      this.inflightResponseCreate ||
      this.awaiting ||
      this.pendingFollowups > 0 ||
      this.responseQueue.length > 0
    )) s = 'thinking';
    else if (this.connected && this.micEnabled) s = 'listening';
    else s = 'idle';
    if (s !== this.state || this._lastHearing !== this.hearing) {
      this.state = s;
      this._lastHearing = this.hearing;
      this.emit('state', { state: s, hearing: this.hearing });
    }
  }
}
