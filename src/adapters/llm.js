'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const MAX_BODY_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 2500;
const MAX_TIMEOUT_MS = DEFAULT_TIMEOUT_MS;
const MAX_CONFIGURED_TIMEOUT_MS = 60000;
const DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';
const DEFAULT_ARK_MODEL = 'doubao-seed-2-2-turbo-261215';

class AdapterFailure extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

function cancelBody(body) {
  try {
    if (body && typeof body.cancel === 'function') {
      Promise.resolve(body.cancel()).catch(() => {});
    }
  } catch (_) { /* Cancellation must not replace the classified failure. */ }
}

function readRootEnv(rootDir) {
  const values = {};
  try {
    const file = path.join(rootDir, '.env');
    if (!fs.existsSync(file)) return values;
    const text = fs.readFileSync(file, 'utf8');
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.replace(/^\uFEFF/, '').trim();
      if (!line || line.startsWith('#')) continue;
      const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (!match) continue;
      let value = match[2].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      } else {
        value = value.replace(/\s+#.*$/, '').trim();
      }
      if (value.startsWith('\u3010') && value.endsWith('\u3011')) {
        value = value.slice(1, -1).trim();
      }
      values[match[1]] = value;
    }
  } catch (_) {
    // An absent or unreadable optional .env must never stop the offline demo.
  }
  return values;
}

function loadEnvIntoProcess(rootDir = path.resolve(__dirname, '..', '..')) {
  const fileValues = readRootEnv(rootDir);
  for (const [key, value] of Object.entries(fileValues)) {
    if (!Object.hasOwn(process.env, key)) {
      process.env[key] = value;
    }
  }
  return fileValues;
}

function environment(options) {
  if (options.env) return options.env;
  if (process.env.NODE_TEST_CONTEXT && !options.rootDir) return process.env;
  const fileValues = readRootEnv(options.rootDir || path.resolve(__dirname, '..', '..'));
  return { ...fileValues, ...process.env };
}

function extractBalancedJsonObject(text) {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

function parseJsonContent(rawText) {
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const candidates = [withoutThink];
  const fenceRe = /```(?:json)?\s*([\s\S]*?)\s*```/gi;
  let match;
  while ((match = fenceRe.exec(withoutThink)) !== null) {
    if (match[1] && match[1].trim()) candidates.push(match[1].trim());
  }
  const balanced = extractBalancedJsonObject(withoutThink);
  if (balanced) candidates.push(balanced);

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      return JSON.parse(candidate);
    } catch (_) {
      // Try next extracted JSON candidate.
    }
  }
  throw new AdapterFailure('invalid_json');
}

async function readJson(response, signal) {
  const length = response.headers && typeof response.headers.get === 'function'
    ? Number(response.headers.get('content-length')) : 0;
  if (length > MAX_BODY_BYTES) {
    cancelBody(response.body);
    throw new AdapterFailure('invalid_json');
  }

  let text;
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    const cancel = () => {
      try { Promise.resolve(reader.cancel()).catch(() => {}); } catch (_) { /* closed */ }
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      while (true) {
        if (signal.aborted) throw new AdapterFailure('timeout');
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_BODY_BYTES) {
          cancel();
          throw new AdapterFailure('invalid_json');
        }
        chunks.push(Buffer.from(value));
      }
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes));
      } catch (_) {
        throw new AdapterFailure('invalid_json');
      }
    } finally {
      signal.removeEventListener('abort', cancel);
      try { reader.releaseLock(); } catch (_) { /* outstanding read was cancelled */ }
    }
  } else if (typeof response.text === 'function') {
    text = await response.text();
  } else if (typeof response.json === 'function') {
    try { text = JSON.stringify(await response.json()); } catch (error) {
      if (error instanceof SyntaxError) throw new AdapterFailure('invalid_json');
      throw error;
    }
  } else {
    throw new AdapterFailure('invalid_json');
  }

  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) {
    throw new AdapterFailure('invalid_json');
  }
  try { return JSON.parse(text); } catch (_) { throw new AdapterFailure('invalid_json'); }
}

// Candidate arguments and identifying or medical text must never leave this process
// through the legacy candidate-selection path.
function publicObservation(value, depth = 0) {
  if (depth > 6) return undefined;
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') return /^[a-z][a-z0-9_]{0,63}$/i.test(value) ? value : undefined;
  if (Array.isArray(value)) {
    return value.slice(0, 64).map((item) => publicObservation(item, depth + 1)).filter((item) => item !== undefined);
  }
  if (!value || typeof value !== 'object') return undefined;
  const result = Object.create(null);
  for (const [key, item] of Object.entries(value).slice(0, 64)) {
    if (!/^[a-z][a-z0-9_]{0,63}$/i.test(key) ||
        /token|secret|password|api_?key|authorization|history|symptom|diagnos|prescri|medical|name|phone|address|script|text|content|^reports?$|(?:^|_)id$|image|base64/i.test(key)) continue;
    const safe = publicObservation(item, depth + 1);
    if (safe !== undefined) result[key] = safe;
  }
  return result;
}

function createLlmAdapter(options = {}) {
  const env = environment(options);
  const hasConfiguredTimeout = env.LLM_TIMEOUT_MS !== undefined && String(env.LLM_TIMEOUT_MS).trim() !== '';
  const configuredTimeout = hasConfiguredTimeout ? Number(env.LLM_TIMEOUT_MS) : NaN;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? Math.max(1, Math.min(MAX_CONFIGURED_TIMEOUT_MS, options.timeoutMs))
    : Number.isFinite(configuredTimeout) && configuredTimeout > 0
      ? Math.max(1, Math.min(MAX_CONFIGURED_TIMEOUT_MS, configuredTimeout))
      : DEFAULT_TIMEOUT_MS;
  const cooldownMs = Number.isFinite(options.cooldownMs) ? Math.max(0, options.cooldownMs) : 30000;
  let openUntil = 0;
  let lastDiagnostic = null;
  let cachedDeploymentModel = null;

  const key = () => {
    const first = typeof env.LLM_API_KEY === 'string' ? env.LLM_API_KEY.trim() : '';
    const fallback = typeof env.DOUBAO_API_KEY === 'string' ? env.DOUBAO_API_KEY.trim() : '';
    return first || fallback;
  };
  const isKeyPastedAsModel = (raw) => {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    const currentKey = key();
    return Boolean(trimmed && currentKey && trimmed === currentKey && /^ark-[0-9a-f-]{20,}$/i.test(trimmed));
  };
  const sanitizeModel = (raw) => {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) return '';
    if (isKeyPastedAsModel(trimmed)) return cachedDeploymentModel || DEFAULT_ARK_MODEL;
    return trimmed;
  };
  const model = () => sanitizeModel(env.LLM_MODEL);
  const visionModel = () => sanitizeModel(env.LLM_VISION_MODEL) || model();
  const circuitOpen = () => performance.now() < openUntil;

  function getEngineStatus() {
    const configured = !!key() && !!model() && typeof (options.fetch || globalThis.fetch) === 'function';
    return {
      mode: configured && !circuitOpen() ? 'live_llm' : 'local_fallback',
      circuitOpen: circuitOpen(),
    };
  }

  function endpoint() {
    const base = typeof env.LLM_BASE_URL === 'string' && env.LLM_BASE_URL.trim()
      ? env.LLM_BASE_URL.trim()
      : typeof env.LLM_API_BASE === 'string' && env.LLM_API_BASE.trim()
        ? env.LLM_API_BASE.trim() : DEFAULT_BASE_URL;
    const url = new URL(base);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new AdapterFailure('not_configured');
    }
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/chat/completions`;
    return url.toString();
  }

  async function requestJson({ body, started, validate }) {
    const apiKey = key();
    if (!apiKey) throw new AdapterFailure('no_key');
    if (!model() && !body.model) throw new AdapterFailure('not_configured');
    if (typeof (options.fetch || globalThis.fetch) !== 'function') throw new AdapterFailure('not_configured');
    const fetchImpl = options.fetch || globalThis.fetch;
    const url = endpoint();
    const controller = new AbortController();
    let timer;
    try {
      const remaining = timeoutMs - (performance.now() - started);
      if (remaining <= 0) throw new AdapterFailure('timeout');
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new AdapterFailure('timeout'));
          controller.abort();
        }, remaining);
      });
      const sendOnce = async (payloadBody) => fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(payloadBody),
        signal: controller.signal,
      });

      const recordUpstreamDiagnostic = async (response) => {
        let code = null;
        let type = null;
        try {
          const errData = await readJson(response, controller.signal);
          const rawCode = errData && errData.error && errData.error.code;
          const rawType = errData && errData.error && errData.error.type;
          if (typeof rawCode === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(rawCode)) code = rawCode;
          if (typeof rawType === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(rawType)) type = rawType;
        } catch (_) {
          cancelBody(response && response.body);
        }
        lastDiagnostic = { status: response ? response.status : 0, code, type };
      };

      const request = (async () => {
        let response = await sendOnce(body);
        if (controller.signal.aborted) {
          cancelBody(response && response.body);
          throw new AdapterFailure('timeout');
        }
        if (response && response.status === 400 && body && body.response_format) {
          await recordUpstreamDiagnostic(response);
          const { response_format: _omitted, ...plainBody } = body;
          response = await sendOnce(plainBody);
          if (controller.signal.aborted) {
            cancelBody(response && response.body);
            throw new AdapterFailure('timeout');
          }
        }
        if (response && response.status === 404 && !cachedDeploymentModel && isKeyPastedAsModel(env.LLM_MODEL)) {
          await recordUpstreamDiagnostic(response);
          try {
            const depUrl = url.replace(/\/chat\/completions$/, '/deployments');
            const depRes = await fetchImpl(depUrl, {
              method: 'GET',
              redirect: 'error',
              headers: { authorization: `Bearer ${apiKey}` },
              signal: controller.signal,
            });
            if (depRes && depRes.ok) {
              const depJson = await readJson(depRes, controller.signal);
              const firstDep = Array.isArray(depJson && depJson.data) && depJson.data[0] && depJson.data[0].id;
              if (typeof firstDep === 'string' && firstDep.trim()) {
                cachedDeploymentModel = firstDep.trim();
                response = await sendOnce({ ...body, model: cachedDeploymentModel });
              }
            } else {
              cancelBody(depRes && depRes.body);
            }
          } catch (_) {
            // Keep original 404 diagnostic if deployments discovery is unavailable.
          }
        }
        if (!response || !response.ok) {
          if (response && !response.bodyUsed) await recordUpstreamDiagnostic(response);
          else if (!response) lastDiagnostic = { status: 0, code: 'no_response', type: null };
          throw new AdapterFailure('upstream_error');
        }
        const data = await readJson(response, controller.signal);
        const msg = data && data.choices && data.choices[0] && data.choices[0].message;
        const content = msg && msg.content;
        let jsonText = content;
        if (Array.isArray(content)) jsonText = content.map(part => part && (part.text || '')).join('');
        if (typeof jsonText !== 'string') throw new AdapterFailure('invalid_plan');
        const parsed = parseJsonContent(jsonText);
        lastDiagnostic = { status: response.status, code: null, type: null };
        return validate(parsed);
      })();
      const output = await Promise.race([request, deadline]);
      if (performance.now() - started >= timeoutMs) throw new AdapterFailure('timeout');
      openUntil = 0;
      return output;
    } catch (error) {
      controller.abort();
      openUntil = performance.now() + cooldownMs;
      if (error instanceof AdapterFailure) throw error;
      if (error && error.name === 'AbortError') throw new AdapterFailure('timeout');
      throw new AdapterFailure('network_error');
    } finally {
      clearTimeout(timer);
    }
  }

  async function reason({ observation, candidates, fallback } = {}) {
    const started = performance.now();
    const finish = (plan, mode, why) => ({ plan, mode, reason: why, durationMs: performance.now() - started });
    const local = (why) => finish(fallback, 'deterministic_fallback', why);
    if (!key()) return local('no_key');
    if (!model()) return local('not_configured');
    try { endpoint(); } catch (_) { return local('not_configured'); }
    if (circuitOpen()) return local('circuit_open');
    if (!Array.isArray(candidates) || candidates.length === 0 || candidates.some((candidate) =>
      !candidate || typeof candidate !== 'object' || typeof candidate.id !== 'string' || !candidate.id.trim())) {
      return local('invalid_plan');
    }
    const allowed = new Map(candidates.map((candidate) => [candidate.id, candidate]));
    if (allowed.size !== candidates.length) return local('invalid_plan');

    const body = {
      model: model(),
      temperature: 0,
      max_tokens: 100,
      messages: [
        { role: 'system', content: 'Select exactly one allowed candidateId using only the supplied enum/count observation. Return only the JSON object required by the schema. Do not generate tool arguments, medical advice or text.' },
        { role: 'user', content: JSON.stringify({
          observation: publicObservation(observation) || {},
          candidates: candidates.map((candidate) => ({
            id: candidate.id,
            ...(typeof candidate.tool === 'string' && /^[a-z_]{1,64}$/.test(candidate.tool) ? { tool: candidate.tool } : {}),
          })),
        }) },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'candidate_selection',
          strict: true,
          schema: {
            type: 'object',
            properties: { candidateId: { type: 'string', enum: [...allowed.keys()] } },
            required: ['candidateId'],
            additionalProperties: false,
          },
        },
      },
    };
    try {
      const selection = await requestJson({
        body, started,
        validate: parsed => {
          if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object' ||
              Object.keys(parsed).length !== 1 || typeof parsed.candidateId !== 'string' || !allowed.has(parsed.candidateId)) {
            throw new AdapterFailure('invalid_plan');
          }
          return allowed.get(parsed.candidateId);
        },
      });
      return finish(selection, 'llm_live', null);
    } catch (error) {
      return local(error instanceof AdapterFailure ? error.reason : 'network_error');
    }
  }

  /**
   * Structured, schema-constrained generation used by the three Radar capabilities.
   * The caller supplies a strict validator and a deterministic fallback; provider
   * content is never trusted as executable code or persistence instructions.
   */
  async function completeJson({ capability, system, payload, validate, fallback, vision = false, image } = {}) {
    const started = performance.now();
    const local = (why) => ({ output: fallback, mode: 'deterministic_fallback', engine: 'local_fallback', reason: why, durationMs: performance.now() - started });
    if (typeof validate !== 'function') throw new TypeError('completeJson requires validate.');
    if (!key()) return local('no_key');
    const selectedModel = vision ? visionModel() : model();
    if (!selectedModel) return local('not_configured');
    try { endpoint(); } catch (_) { return local('not_configured'); }
    if (circuitOpen()) return local('circuit_open');
    const userContent = image ? [
      { type: 'text', text: JSON.stringify({ capability, ...(payload || {}) }) },
      { type: 'image_url', image_url: { url: image } },
    ] : JSON.stringify({ capability, ...(payload || {}) });
    const body = {
      model: selectedModel,
      temperature: 0,
      max_tokens: 900,
      messages: [
        { role: 'system', content: `${system}\n仅返回合法 JSON，不输出 Markdown。不得给出疾病判断、用药剂量调整或替代医生的结论。` },
        { role: 'user', content: userContent },
      ],
      response_format: { type: 'json_object' },
    };
    try {
      const output = await requestJson({ body, started, validate });
      return { output, mode: 'llm_live', engine: 'doubao_llm', reason: null, durationMs: performance.now() - started };
    } catch (error) {
      return local(error instanceof AdapterFailure ? error.reason : 'network_error');
    }
  }

  return { reason, completeJson, getEngineStatus, getLastDiagnostic: () => lastDiagnostic, timeoutMs };
}

module.exports = { createLlmAdapter, readRootEnv, loadEnvIntoProcess, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS };
