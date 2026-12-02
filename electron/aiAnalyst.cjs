'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_MODELS = {
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4o-mini',
  claude: 'claude-3-5-haiku-latest',
  ollama: 'llama3.2',
};

const VALID_PROVIDERS = new Set(['gemini', 'openai', 'claude', 'ollama']);

function createAiAnalyst({ app, safeStorage }) {
  const configPath = () => path.join(app.getPath('userData'), 'ai-analyst-config.json');

  const isEncryptionAvailable = () => {
    try {
      return Boolean(safeStorage && safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  };

  function loadRaw() {
    try {
      const text = fs.readFileSync(configPath(), 'utf8');
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // first run
    }
    return {};
  }

  function saveRaw(obj) {
    fs.writeFileSync(configPath(), JSON.stringify(obj, null, 2), 'utf8');
  }

  function decryptKey(raw) {
    if (!raw) return '';
    if (raw.encryptedApiKey && isEncryptionAvailable()) {
      try {
        return safeStorage.decryptString(Buffer.from(raw.encryptedApiKey, 'base64'));
      } catch {
        return '';
      }
    }
    if (typeof raw.plainApiKey === 'string') {
      return raw.plainApiKey;
    }
    return '';
  }

  function getConfig() {
    const raw = loadRaw();
    const provider = VALID_PROVIDERS.has(raw.provider) ? raw.provider : 'gemini';
    const key = decryptKey(raw);
    return {
      enabled: Boolean(raw.enabled),
      provider,
      model:
        typeof raw.model === 'string' && raw.model.trim()
          ? raw.model.trim()
          : DEFAULT_MODELS[provider],
      ollamaUrl:
        typeof raw.ollamaUrl === 'string' && raw.ollamaUrl.trim()
          ? raw.ollamaUrl.trim().replace(/\/+$/, '')
          : 'http://127.0.0.1:11434',
      redactSensitive: raw.redactSensitive !== false,
      macOuiOnly: raw.macOuiOnly !== false,
      hasApiKey: Boolean(key),
      encryptionAvailable: isEncryptionAvailable(),
    };
  }

  function saveConfig(patch = {}) {
    const current = loadRaw();
    const provider = VALID_PROVIDERS.has(patch.provider)
      ? patch.provider
      : VALID_PROVIDERS.has(current.provider)
        ? current.provider
        : 'gemini';

    const next = {
      ...current,
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : Boolean(current.enabled),
      provider,
      model:
        typeof patch.model === 'string' && patch.model.trim()
          ? patch.model.trim()
          : current.model || DEFAULT_MODELS[provider],
      ollamaUrl:
        typeof patch.ollamaUrl === 'string' && patch.ollamaUrl.trim()
          ? patch.ollamaUrl.trim().replace(/\/+$/, '')
          : current.ollamaUrl || 'http://127.0.0.1:11434',
      redactSensitive:
        patch.redactSensitive !== undefined
          ? Boolean(patch.redactSensitive)
          : current.redactSensitive !== false,
      macOuiOnly:
        patch.macOuiOnly !== undefined ? Boolean(patch.macOuiOnly) : current.macOuiOnly !== false,
    };

    if (patch.clearApiKey) {
      delete next.encryptedApiKey;
      delete next.plainApiKey;
    } else if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
      const trimmed = patch.apiKey.trim();
      if (isEncryptionAvailable()) {
        next.encryptedApiKey = safeStorage.encryptString(trimmed).toString('base64');
        delete next.plainApiKey;
      } else {
        next.plainApiKey = trimmed;
        delete next.encryptedApiKey;
      }
    }

    saveRaw(next);
    return getConfig();
  }

  async function callProvider({
    provider,
    model,
    apiKey,
    ollamaUrl,
    systemPrompt,
    messages,
    expectJson = false,
  }) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 35000);
    const t0 = Date.now();

    try {
      if (provider === 'gemini') {
        if (!apiKey) throw new Error('Gemini API key is not configured.');
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const contents = messages.map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: String(m.content || '') }],
        }));
        const generationConfig = {
          temperature: 0.2,
          // Thinking models (Gemini 2.5/3.x) count internal reasoning tokens against maxOutputTokens
          maxOutputTokens: 4096,
          ...(expectJson ? { responseMimeType: 'application/json' } : {}),
        };
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents,
            generationConfig,
          }),
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error?.message || `Gemini API error (${res.status})`);
        }
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const visibleParts = parts.filter((p) => !p.thought);
        const text = (visibleParts.length > 0 ? visibleParts : parts)
          .map((p) => p.text || '')
          .join('')
          .trim();
        return { text, latencyMs: Date.now() - t0 };
      }

      if (provider === 'openai') {
        if (!apiKey) throw new Error('OpenAI API key is not configured.');
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            temperature: 0.2,
            max_tokens: 2048,
            ...(expectJson ? { response_format: { type: 'json_object' } } : {}),
            messages: [
              { role: 'system', content: systemPrompt },
              ...messages.map((m) => ({
                role: m.role === 'assistant' ? 'assistant' : 'user',
                content: String(m.content || ''),
              })),
            ],
          }),
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error?.message || `OpenAI API error (${res.status})`);
        }
        const text = String(data?.choices?.[0]?.message?.content || '').trim();
        return { text, latencyMs: Date.now() - t0 };
      }

      if (provider === 'claude') {
        if (!apiKey) throw new Error('Anthropic API key is not configured.');
        const res = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model,
            max_tokens: 2048,
            temperature: 0.2,
            system: systemPrompt,
            messages: messages.map((m) => ({
              role: m.role === 'assistant' ? 'assistant' : 'user',
              content: String(m.content || ''),
            })),
          }),
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error?.message || `Anthropic API error (${res.status})`);
        }
        const text = (data?.content || [])
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('')
          .trim();
        return { text, latencyMs: Date.now() - t0 };
      }

      if (provider === 'ollama') {
        const base = (ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
        const res = await fetch(`${base}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            stream: false,
            messages: [
              { role: 'system', content: systemPrompt },
              ...messages.map((m) => ({
                role: m.role === 'assistant' ? 'assistant' : 'user',
                content: String(m.content || ''),
              })),
            ],
          }),
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || `Ollama error (${res.status})`);
        }
        const text = String(data?.message?.content || '').trim();
        return { text, latencyMs: Date.now() - t0 };
      }

      throw new Error(`Unsupported AI provider: ${provider}`);
    } finally {
      clearTimeout(timeout);
    }
  }

  async function testConnection(override = {}) {
    const cfg = getConfig();
    const raw = loadRaw();
    const provider = VALID_PROVIDERS.has(override.provider) ? override.provider : cfg.provider;
    const model =
      typeof override.model === 'string' && override.model.trim()
        ? override.model.trim()
        : cfg.model || DEFAULT_MODELS[provider];
    const apiKey =
      typeof override.apiKey === 'string' && override.apiKey.trim()
        ? override.apiKey.trim()
        : decryptKey(raw);
    const ollamaUrl =
      typeof override.ollamaUrl === 'string' && override.ollamaUrl.trim()
        ? override.ollamaUrl.trim()
        : cfg.ollamaUrl;

    try {
      const res = await callProvider({
        provider,
        model,
        apiKey,
        ollamaUrl,
        systemPrompt: 'You are a connectivity check. Reply with exactly: OK',
        messages: [{ role: 'user', content: 'Ping' }],
      });
      return {
        ok: true,
        provider,
        model,
        latencyMs: res.latencyMs,
        message: `Connected to ${provider} (${model}) in ${res.latencyMs} ms.`,
      };
    } catch (err) {
      return {
        ok: false,
        provider,
        model,
        error: err instanceof Error ? err.message : 'Connection failed.',
      };
    }
  }

  function parseStructuredVerdict(rawText) {
    const cleaned = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(cleaned.slice(start, end + 1));
        const v = String(parsed.verdict || '').toLowerCase();
        const verdict =
          v === 'high-risk' || v === 'high_risk' || v === 'high'
            ? 'high-risk'
            : v === 'likely-benign' || v === 'likely_benign' || v === 'benign' || v === 'low'
              ? 'likely-benign'
              : 'needs-investigation';
        const confRaw = String(parsed.confidence || 'Medium');
        const confidence = /high/i.test(confRaw)
          ? 'High'
          : /low/i.test(confRaw)
            ? 'Low'
            : 'Medium';
        return {
          verdict,
          confidence,
          summary: String(parsed.summary || rawText).trim(),
          redFlags: Array.isArray(parsed.redFlags) ? parsed.redFlags.map(String).slice(0, 5) : [],
          benignSignals: Array.isArray(parsed.benignSignals)
            ? parsed.benignSignals.map(String).slice(0, 5)
            : [],
          recommendedSteps: Array.isArray(parsed.recommendedSteps)
            ? parsed.recommendedSteps.map(String).slice(0, 4)
            : [],
        };
      } catch {
        // fall through to plain text summary
      }
    }
    return {
      verdict: 'needs-investigation',
      confidence: 'Medium',
      summary: rawText || 'Unable to parse AI response.',
      redFlags: [],
      benignSignals: [],
      recommendedSteps: [],
    };
  }

  async function evaluateAlert({ payload, followUpQuestion, priorMessages = [] }) {
    const cfg = getConfig();
    if (!cfg.enabled) {
      return {
        ok: false,
        needsSetup: true,
        error: 'AI Threat Analyst is turned off. Enable it in Settings to evaluate alerts.',
      };
    }
    const raw = loadRaw();
    const apiKey = decryptKey(raw);
    if (cfg.provider !== 'ollama' && !apiKey) {
      return {
        ok: false,
        needsSetup: true,
        error: `No API key saved for ${cfg.provider}. Add your key in AI Settings.`,
      };
    }

    const sanitizedJson = JSON.stringify(payload || {}, null, 2);

    try {
      if (followUpQuestion && String(followUpQuestion).trim()) {
        const systemPrompt =
          'You are GlassShark AI Threat Analyst, a concise Windows network security advisor. Answer the user follow-up question based strictly on the sanitized alert metadata and prior analysis. Be practical, honest about uncertainty, and keep answers to 2-4 crisp sentences.';
        const messages = [
          {
            role: 'user',
            content: `Sanitized alert metadata:\n${sanitizedJson}`,
          },
          ...priorMessages.slice(-8).map((m) => ({
            role: m.role === 'assistant' ? 'assistant' : 'user',
            content: String(m.content || ''),
          })),
          {
            role: 'user',
            content: String(followUpQuestion).trim(),
          },
        ];
        const res = await callProvider({
          provider: cfg.provider,
          model: cfg.model,
          apiKey,
          ollamaUrl: cfg.ollamaUrl,
          systemPrompt,
          messages,
        });
        return {
          ok: true,
          replyText: res.text,
          provider: cfg.provider,
          model: cfg.model,
          latencyMs: res.latencyMs,
        };
      }

      const systemPrompt = `You are GlassShark AI Threat Analyst, a Windows 11 network security & LAN diagnostics expert.
Evaluate the sanitized network alert metadata and respond with ONLY valid JSON matching this exact schema:
{
  "verdict": "likely-benign" | "needs-investigation" | "high-risk",
  "confidence": "Low" | "Medium" | "High",
  "summary": "2-3 clear sentences in plain English explaining what this process, endpoint, port, or MAC OUI vendor likely is and whether it looks benign or suspicious.",
  "redFlags": ["short bullet 1", "short bullet 2"],
  "benignSignals": ["short bullet 1", "short bullet 2"],
  "recommendedSteps": ["concrete action 1", "concrete action 2"]
}
Rules:
- Never claim certainty about live IP reputation if not provided.
- If a MAC OUI prefix belongs to a known vendor (e.g. EC:30:DD = eero inc., Apple, Google, etc.), identify it clearly.
- Keep bullets concise and actionable for a home/pro Windows user.`;

      const res = await callProvider({
        provider: cfg.provider,
        model: cfg.model,
        apiKey,
        ollamaUrl: cfg.ollamaUrl,
        systemPrompt,
        expectJson: true,
        messages: [
          {
            role: 'user',
            content: `Evaluate this sanitized GlassShark alert:\n${sanitizedJson}`,
          },
        ],
      });

      const structured = parseStructuredVerdict(res.text);
      return {
        ok: true,
        ...structured,
        provider: cfg.provider,
        model: cfg.model,
        latencyMs: res.latencyMs,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'AI evaluation failed.',
      };
    }
  }

  return {
    getConfig,
    saveConfig,
    testConnection,
    evaluateAlert,
  };
}

module.exports = { createAiAnalyst };
