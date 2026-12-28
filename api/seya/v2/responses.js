function toResponsesTool(tool) {
  return {
    type: "function",
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  };
}

function toResponsesInput(input) {
  return (input || []).map((item) => {
    if (item.type === "function_call" || item.type === "function_call_output") {
      return item;
    }
    return { role: item.role, content: String(item.content || "") };
  });
}

function readOutput(payload) {
  const calls = [];
  const texts = [];
  for (const item of payload?.output || []) {
    if (item.type === "function_call") {
      let args = {};
      try {
        args = JSON.parse(item.arguments || "{}");
      } catch {
        args = {};
      }
      calls.push({
        name: item.name,
        arguments: args,
        callId: item.call_id || item.id,
      });
    }
    if (item.type === "message") {
      for (const part of item.content || []) {
        if (part.type === "output_text" && part.text) {
          texts.push(part.text);
        }
      }
    }
  }
  return { calls, message: texts.join("\n").trim() };
}

function readUsage(payload) {
  const usage = payload?.usage && typeof payload.usage === "object" ? payload.usage : null;
  if (!usage) {
    return null;
  }
  const input = Number(usage.input_tokens);
  const output = Number(usage.output_tokens);
  if (!Number.isFinite(input) && !Number.isFinite(output)) {
    return null;
  }
  const inputDetails = usage.input_tokens_details && typeof usage.input_tokens_details === "object" ? usage.input_tokens_details : {};
  const outputDetails = usage.output_tokens_details && typeof usage.output_tokens_details === "object" ? usage.output_tokens_details : {};
  return {
    input: Number.isFinite(input) ? input : 0,
    output: Number.isFinite(output) ? output : 0,
    cached: Number(inputDetails.cached_tokens) || 0,
    reasoning: Number(outputDetails.reasoning_tokens) || 0,
  };
}

async function createResponse({ apiKey, model, instructions, input, tools, fetchImpl, reasoning, promptCacheKey }) {
  const body = {
    model,
    instructions,
    input: toResponsesInput(input),
    tools: (tools || []).map(toResponsesTool),
  };
  if (reasoning) {
    body.reasoning = { effort: reasoning === true ? "low" : reasoning };
  }
  if (promptCacheKey) {
    body.prompt_cache_key = String(promptCacheKey);
  }
  const post = (payload) => (fetchImpl || fetch)("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  let response;
  let payload = {};
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      response = await post(body);
      payload = await response.json().catch(() => ({}));
    } catch (error) {
      if (attempt === 2) {
        throw error;
      }
      continue;
    }
    if (response.ok) {
      break;
    }
    const message = String(payload?.error?.message || "");
    if (body.prompt_cache_key && /prompt_cache_key|unknown parameter|unsupported/i.test(message)) {
      delete body.prompt_cache_key;
      continue;
    }
    if (body.reasoning && /reasoning|unsupported|unknown parameter/i.test(message)) {
      delete body.reasoning;
      continue;
    }
    const spendLimit = /spend limit|insufficient_quota|billing/i.test(message);
    const transient = !spendLimit && (response.status === 429 || response.status >= 500);
    if (transient && attempt < 2) {
      continue;
    }
    break;
  }
  if (!response.ok) {
    const error = new Error(payload?.error?.message || "responses_failed");
    error.status = response.status;
    throw error;
  }
  return { ...readOutput(payload), usage: readUsage(payload) };
}

module.exports = {
  createResponse,
  readOutput,
  toResponsesInput,
};
