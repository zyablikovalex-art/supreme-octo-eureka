// Groq API client: errors in plain Russian, automatic waiting on rate limits, streaming.
const API = 'https://api.groq.com/openai/v1';
const MAX_WAIT = 90; // seconds; longer waits mean a daily limit, not a per-minute one

const MESSAGES = {
  401: 'Groq не принял ключ. Проверьте его или создайте новый.',
  413: 'Запрос слишком большой для лимитов вашего тарифа Groq.',
  429: 'Достигнут лимит Groq. Подождите и повторите.',
};

async function request(path, key, options = {}) {
  let response;
  try {
    response = await fetch(API + path, {
      ...options,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('Не удалось связаться с Groq. Проверьте интернет, VPN и блокировщики.');
  }
  if (response.ok) return response;
  const detail = (await response.json().catch(() => null))?.error?.message || '';
  const error = new Error(`${MESSAGES[response.status] || `Ошибка Groq (${response.status}).`} ${detail}`.trim());
  error.status = response.status;
  const wait = detail.match(/try again in (?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)(ms|s))?/i);
  if (wait) {
    const seconds = Number(wait[3] || 0) / (wait[4] === 'ms' ? 1000 : 1);
    error.retryAfter = Math.ceil(Number(wait[1] || 0) * 3600 + Number(wait[2] || 0) * 60 + seconds) + 1;
  }
  throw error;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(new DOMException('Stopped', 'AbortError')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}

export async function listModels(key) {
  const { data } = await (await request('/models', key)).json();
  return data.filter((model) => model.active !== false).map((model) => model.id);
}

// Streams one completion. Callbacks: onReasoning(text), onTool(tool), onWait(secondsLeft or 0).
export async function complete({ key, signal, onReasoning, onTool, onWait, ...body }) {
  let response;
  for (let attempt = 1; !response; attempt += 1) {
    try {
      response = await request('/chat/completions', key, {
        method: 'POST', signal, body: JSON.stringify({ ...body, stream: true }),
      });
    } catch (error) {
      if (error.status !== 429 || !error.retryAfter || error.retryAfter > MAX_WAIT || attempt > 3) throw error;
      for (let left = error.retryAfter; left > 0; left -= 1) {
        onWait?.(left);
        await sleep(1000, signal);
      }
      onWait?.(0);
    }
  }

  const result = { content: '', calls: [], tools: [], finish: null };
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (let done = false; !done;) {
    const chunk = await reader.read();
    done = chunk.done;
    buffer += done ? '\n' : chunk.value;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const data = line.startsWith('data:') ? line.slice(5).trim() : '';
      if (!data || data === '[DONE]') continue;
      const event = JSON.parse(data);
      if (event.error) throw new Error(`Ошибка Groq. ${event.error.message || ''}`.trim());
      const choice = event.choices?.[0];
      if (!choice) continue;
      result.finish = choice.finish_reason || result.finish;
      const delta = choice.delta || {};
      result.content += delta.content || '';
      if (delta.reasoning) onReasoning?.(delta.reasoning);
      for (const call of delta.tool_calls || []) {
        const known = result.calls[call.index] ||= { name: '', arguments: '' };
        known.name += call.function?.name || '';
        known.arguments += call.function?.arguments || '';
      }
      // Built-in tools arrive twice: first the arguments, then the same index with output.
      for (const tool of delta.executed_tools || []) {
        if (!tool.output) onTool?.(tool);
        else result.tools.push(tool);
      }
    }
  }
  if (result.finish === 'length') throw new Error('Модель не уложилась в лимит длины ответа. Повторите или упростите запрос.');
  return result;
}
