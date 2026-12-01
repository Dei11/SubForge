// Cloudflare Worker. From this folder: npx wrangler deploy
// Paste the workers.dev address into SPEECH_ENDPOINT in index.html.

const MODEL = "@cf/openai/whisper-large-v3-turbo";

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
  };
}

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(),
    },
  });
}

function stampToSeconds(value) {
  const parts = String(value || "")
    .trim()
    .split(":");
  const seconds = Number(parts.pop());
  const minutes = Number(parts.pop() || 0);
  const hours = Number(parts.pop() || 0);
  if (![seconds, minutes, hours].every(Number.isFinite)) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

function cuesFromVtt(vtt) {
  const lines = String(vtt || "").split(/\r?\n/);
  const cues = [];
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(
      /(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{3}\s+-->\s+(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{3}/,
    );
    if (!match) continue;
    const times = lines[i].split("-->");
    const start = stampToSeconds(times[0].trim().replace(",", "."));
    const end = stampToSeconds(times[1].trim().replace(",", "."));
    const text = [];
    for (let j = i + 1; j < lines.length && lines[j].trim(); j++) {
      text.push(lines[j].trim());
      i = j;
    }
    if (start == null || !text.length) continue;
    cues.push({ text: text.join(" "), start, end });
  }
  return cues;
}

function timedWords(result) {
  if (Array.isArray(result.words) && result.words.length) return result.words;
  const nested = [];
  const segments = Array.isArray(result.segments) ? result.segments : [];
  for (let i = 0; i < segments.length; i++) {
    const words = segments[i] && segments[i].words;
    if (Array.isArray(words)) nested.push(...words);
  }
  return nested;
}

function segmentCues(result) {
  const segments = Array.isArray(result.segments) ? result.segments : [];
  return segments
    .map((segment) => ({
      text: segment.text || "",
      start: Number(segment.start) || 0,
      end: segment.end == null ? null : Number(segment.end),
    }))
    .filter((segment) => segment.text.trim());
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }
    if (request.method !== "POST") {
      return json({ error: "Send the audio with the request." }, 405);
    }
    let body;
    try {
      body = await request.json();
    } catch (err) {
      return json({ error: "The audio was not readable." }, 400);
    }
    const audio = body && body.audio;
    if (typeof audio !== "string" || audio.length < 100) {
      return json({ error: "Missing audio." }, 400);
    }
    if (audio.length > 90000000) {
      return json(
        { error: "That video is too long for one read. Try a shorter clip." },
        413,
      );
    }
    if (!env.AI) {
      return json({ error: "The speech model is not connected." }, 500);
    }

    let result;
    try {
      result = await env.AI.run(MODEL, {
        audio,
        task: "transcribe",
        language: "ro",
        vad_filter: true,
        condition_on_previous_text: false,
        beam_size: 5,
        initial_prompt: "Vorbire în limba română, cu diacritice.",
      });
    } catch (err) {
      const message = err && err.message ? String(err.message) : "";
      const clean = message.replace(/\s+/g, " ").trim();
      return json(
        {
          error:
            clean && clean.length <= 180
              ? clean
              : "The speech model could not read this audio.",
        },
        502,
      );
    }

    if (!result || typeof result !== "object") {
      return json({ error: "The speech model returned nothing." }, 502);
    }

    const words = timedWords(result).map((word) => ({
      word: word.word || word.text || "",
      start: Number(word.start) || 0,
      end: word.end == null ? null : Number(word.end),
    }));
    let chunks = segmentCues(result);
    if (!chunks.length) chunks = cuesFromVtt(result.vtt);
    const text =
      typeof result.text === "string"
        ? result.text
        : words
            .map((word) => word.word)
            .join(" ")
            .trim();
    return json({ text, words, chunks });
  },
};
