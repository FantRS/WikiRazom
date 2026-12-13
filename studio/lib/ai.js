"use strict";
/*
 * Помічник ІІ на сервері (кнопка ✦): проксі до Claude API через офіційний SDK.
 * Ключ береться зі змінної ANTHROPIC_API_KEY і ніколи не потрапляє в браузер.
 * Потрібен пакет @anthropic-ai/sdk (npm install).
 */
const {httpErr} = require("./util");

const DEFAULT_MODEL = "claude-opus-5-5";
const SYSTEM = "Ти помічник у редакторі блок-схем «Студія схем». Відповідай українською, точно й стисло. Коли просять JSON — поверни лише JSON без пояснень і без блоків коду.";

/* Сервер приймає лише відомі завдання з власними системними підказками й лімітом відповіді:
   довільний system від клієнта перетворював би сервер на відкритий проксі до ключа компанії */
const TASKS = {
  "text-to-diagram": {json: true, maxTokens: 4000, system: SYSTEM + " Завдання: з тексту користувача побудувати блок-схему бізнес-процесу (кроки, рішення так/ні, старт і кінець, відкриті питання) і повернути лише JSON у форматі, який описано в запиті. Інших завдань не виконуй."},
  "check": {json: false, maxTokens: 2000, system: SYSTEM + " Завдання: знайти в наданій схемі процесу суперечності, логічні розриви, кроки без виходу, рішення без гілок, дублі й неоднозначності. Посилайся на блоки як [id]. Інших завдань не виконуй."},
  "gaps": {json: false, maxTokens: 2000, system: SYSTEM + " Завдання: перелічити, що команда могла не врахувати в наданій схемі процесу: ризики, винятки, ролі, дані, строки, перевірки. Посилайся на блоки як [id]. Інших завдань не виконуй."},
  "layout-suggest": {json: false, maxTokens: 1500, system: SYSTEM + " Завдання: запропонувати, як зробити надану схему процесу зрозумілішою (порядок, групування в зони, підписи стрілок). Посилайся на блоки як [id]. Інших завдань не виконуй."}
};

class AI {
  constructor(env = process.env) {
    this.env = env;
    this.model = env.AI_MODEL || DEFAULT_MODEL;
    this.key = env.ANTHROPIC_API_KEY || "";
    this.fallbacks = (env.AI_FALLBACKS || "on") !== "off";
    this.client = null;
    this.sdkError = null;
  }
  available() {
    if (!this.key) return false;
    return !!this._client();
  }
  status() {
    if (!this.key) return {enabled: false, reason: "Не задано ANTHROPIC_API_KEY"};
    if (!this._client()) return {enabled: false, reason: "Не встановлено пакет @anthropic-ai/sdk (npm install)"};
    return {enabled: true, model: this.model, fallbacks: this.fallbacks};
  }
  _client() {
    if (this.client) return this.client;
    try {
      const mod = require("@anthropic-ai/sdk");
      const Anthropic = mod.default || mod.Anthropic || mod;
      this.Anthropic = Anthropic;
      this.client = new Anthropic({apiKey: this.key, baseURL: this.env.ANTHROPIC_BASE_URL || undefined, maxRetries: 2, timeout: 5 * 60e3});
    } catch (e) { this.sdkError = e; return null; }
    return this.client;
  }

  async complete({input, json = false, system, maxTokens = 4000}) {
    const client = this._client();
    if (!this.key || !client) throw httpErr(501, "Помічник ІІ не налаштований на сервері", "ai_not_configured");
    if (typeof input !== "string" || !input.trim()) throw httpErr(400, "Порожній запит");
    if (input.length > 120000) throw httpErr(413, "Запит задовгий (до 120 000 символів)");
    const params = {
      model: this.model,
      max_tokens: Math.min(4000, maxTokens),
      system: system || SYSTEM,
      messages: [{role: "user", content: input}]
    };
    if (this.fallbacks) { params.betas = ["server-side-fallback-2026-07-01"]; params.fallbacks = "default"; }
    let res;
    try {
      res = await client.beta.messages.create(params);
    } catch (e) {
      const A = this.Anthropic;
      if (A && e instanceof A.RateLimitError) throw httpErr(429, "Ліміт запитів до Claude вичерпано. Спробуйте за хвилину");
      if (A && e instanceof A.AuthenticationError) throw httpErr(502, "Claude API відхилив ключ. Перевірте ANTHROPIC_API_KEY");
      if (A && e instanceof A.BadRequestError) throw httpErr(502, "Claude API не прийняв запит: " + String(e.message).slice(0, 200));
      if (A && e instanceof A.APIError) throw httpErr(502, "Помилка Claude API (" + (e.status || "мережа") + ")");
      throw httpErr(502, "Не вдалося зв'язатися з Claude API");
    }
    if (res.stop_reason === "refusal") throw httpErr(422, "Claude відмовився обробити цей запит", "refusal");
    const text = (res.content || []).filter(b => b.type === "text").map(b => b.text).join("");
    if (!text) throw httpErr(502, "Порожня відповідь від Claude");
    const u = res.usage || {};
    let out = {text, truncated: res.stop_reason === "max_tokens", model: res.model || this.model, usage: (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0)};
    if (json) {
      const m = text.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
      try { out.json = JSON.parse(m ? m[0] : text); } catch (e) { throw httpErr(502, "Claude повернув некоректний JSON. Спробуйте ще раз"); }
    }
    return out;
  }
}

module.exports = {AI, TASKS};
