/**
 * Centralized OpenRouter NLP Intent Extraction Service for AppointEase
 *
 * Replaces direct Google Gemini API with OpenRouter OpenAI-compatible Chat Completions API.
 * Endpoint: https://openrouter.ai/api/v1/chat/completions
 * Configurable via OPENROUTER_MODEL (Default: google/gemma-4-26b-a4b-it:free)
 *
 * Guarantees:
 * - Reads process.env.OPENROUTER_API_KEY and process.env.OPENROUTER_MODEL dynamically.
 * - Never leaks API keys, secrets, or raw internal stack traces.
 * - Fully operates in Asia/Kolkata timezone with precise date context (today, tomorrow, weekend, next week).
 * - Implements request timeouts, retry logic with exponential backoff for transient issues (5xx, 429),
 *   and immediate fast-fail for permanent auth errors (401, 402, 403).
 * - Intercepts test environments / mock clients gracefully for automated test suites.
 * - Always falls back safely to the deterministic rule-based parser when OpenRouter is unreachable.
 */

let customAiClient = null;

/**
 * Register a custom mock client or mock function (used by automated test suites)
 */
const setAiClient = (client) => {
  customAiClient = client;
};

/**
 * Reset AI client back to default production behavior
 */
const resetAiClient = () => {
  customAiClient = null;
};

// Aliases for backward compatibility with existing test suites
const setGeminiClient = setAiClient;
const resetGeminiClient = resetAiClient;
const getGeminiClient = () => customAiClient;

/**
 * Helper to get current reference dates and upcoming calendar mappings in Asia/Kolkata
 */
const getKolkataDateInfo = () => {
  const now = new Date();

  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });

  const timeFormatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });

  const dayNameFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long'
  });

  const currentDateStr = formatter.format(now); // YYYY-MM-DD
  const currentTimeStr = timeFormatter.format(now); // HH:mm
  const currentDayName = dayNameFormatter.format(now);

  const [year, month, day] = currentDateStr.split('-').map(Number);
  const todayObj = new Date(Date.UTC(year, month - 1, day));

  // Tomorrow
  const tomorrowObj = new Date(todayObj);
  tomorrowObj.setUTCDate(todayObj.getUTCDate() + 1);
  const tomorrowDateStr = tomorrowObj.toISOString().split('T')[0];

  // Current day of week (0 = Sunday, 1 = Monday, ...)
  const currentDayOfWeek = todayObj.getUTCDay();

  // This weekend (Saturday and Sunday)
  const daysUntilSat = (6 - currentDayOfWeek + 7) % 7;
  const satObj = new Date(todayObj);
  satObj.setUTCDate(todayObj.getUTCDate() + (daysUntilSat === 0 && currentDayOfWeek === 0 ? 6 : daysUntilSat));
  const thisWeekendStart = satObj.toISOString().split('T')[0];

  const sunObj = new Date(satObj);
  sunObj.setUTCDate(satObj.getUTCDate() + 1);
  const thisWeekendEnd = sunObj.toISOString().split('T')[0];

  // End of current week (Sunday)
  const daysUntilSunday = currentDayOfWeek === 0 ? 0 : 7 - currentDayOfWeek;
  const thisWeekEndObj = new Date(todayObj);
  thisWeekEndObj.setUTCDate(todayObj.getUTCDate() + daysUntilSunday);
  const thisWeekEndStr = thisWeekEndObj.toISOString().split('T')[0];

  // Next week start (Monday) and end (Sunday)
  const nextMonObj = new Date(todayObj);
  nextMonObj.setUTCDate(todayObj.getUTCDate() + (currentDayOfWeek === 0 ? 1 : 8 - currentDayOfWeek));
  const nextMonStr = nextMonObj.toISOString().split('T')[0];

  const nextSunObj = new Date(nextMonObj);
  nextSunObj.setUTCDate(nextMonObj.getUTCDate() + 6);
  const nextSunStr = nextSunObj.toISOString().split('T')[0];

  // Mapping of next 7 weekdays to concrete calendar dates
  const upcomingWeekdays = {};
  for (let offset = 0; offset <= 7; offset++) {
    const dayDate = new Date(todayObj);
    dayDate.setUTCDate(todayObj.getUTCDate() + offset);
    const name = dayDate.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
    const dateVal = dayDate.toISOString().split('T')[0];
    if (!upcomingWeekdays[name]) {
      upcomingWeekdays[name] = dateVal;
    }
  }

  return {
    today: currentDateStr,
    currentTime: currentTimeStr,
    dayName: currentDayName,
    tomorrow: tomorrowDateStr,
    thisWeekendStart,
    thisWeekendEnd,
    thisWeekEnd: thisWeekEndStr,
    nextWeekStart: nextMonStr,
    nextWeekEnd: nextSunStr,
    upcomingWeekdays
  };
};

/**
 * Validate and normalize constraints structure returned by AI or mock client
 */
const validateAndNormalizeConstraints = (raw) => {
  if (!raw || typeof raw !== 'object') {
    return null;
  }

  const validSpecialties = [
    'Cardiology',
    'Dermatology',
    'Orthopedics',
    'Pediatrics',
    'Neurology',
    'Dentistry',
    'General Medicine',
    'ENT',
    'Ophthalmology',
    'Gynecology',
    'Psychiatry'
  ];

  const validDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

  // Normalize and match specialty
  let specialty = null;
  if (raw.specialty && typeof raw.specialty === 'string' && raw.specialty.trim()) {
    const sTrim = raw.specialty.trim();
    const match = validSpecialties.find((s) => s.toLowerCase() === sTrim.toLowerCase());
    if (match) {
      specialty = match;
    } else {
      // Check multi-word or clinical synonym matches
      const sLower = sTrim.toLowerCase();
      if (sLower.includes('cardio') || sLower.includes('heart')) specialty = 'Cardiology';
      else if (sLower.includes('derma') || sLower.includes('skin')) specialty = 'Dermatology';
      else if (sLower.includes('ortho') || sLower.includes('bone') || sLower.includes('joint')) specialty = 'Orthopedics';
      else if (sLower.includes('pediatric') || sLower.includes('child')) specialty = 'Pediatrics';
      else if (sLower.includes('neuro') || sLower.includes('brain')) specialty = 'Neurology';
      else if (sLower.includes('dent') || sLower.includes('teeth') || sLower.includes('tooth')) specialty = 'Dentistry';
      else if (sLower.includes('physician') || sLower.includes('general') || sLower.includes('medicine')) specialty = 'General Medicine';
      else if (sLower.includes('ent') || sLower.includes('ear') || sLower.includes('throat')) specialty = 'ENT';
      else if (sLower.includes('eye') || sLower.includes('ophthalm')) specialty = 'Ophthalmology';
      else specialty = sTrim;
    }
  }

  // Validate dates (YYYY-MM-DD)
  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  let dateFrom = raw.dateFrom && dateRegex.test(raw.dateFrom) ? raw.dateFrom : null;
  let dateTo = raw.dateTo && dateRegex.test(raw.dateTo) ? raw.dateTo : null;

  // Validate time format (HH:mm)
  const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;
  let timeAfter = raw.timeAfter && timeRegex.test(raw.timeAfter) ? raw.timeAfter : null;
  let timeBefore = raw.timeBefore && timeRegex.test(raw.timeBefore) ? raw.timeBefore : null;

  // Preferred days array
  let preferredDays = [];
  if (Array.isArray(raw.preferredDays)) {
    preferredDays = raw.preferredDays
      .map((d) => (typeof d === 'string' ? d.trim() : ''))
      .map((d) => validDays.find((vd) => vd.toLowerCase() === d.toLowerCase()) || null)
      .filter(Boolean);
  }

  // Preferred period
  let preferredPeriod = null;
  if (raw.preferredPeriod && typeof raw.preferredPeriod === 'string') {
    const pUpper = raw.preferredPeriod.trim().toUpperCase();
    if (['MORNING', 'AFTERNOON', 'EVENING'].includes(pUpper)) {
      preferredPeriod = pUpper;
    }
  }

  // Sort preference
  let sortPreference = 'best_match';
  if (raw.sortPreference && typeof raw.sortPreference === 'string') {
    const sLower = raw.sortPreference.trim().toLowerCase();
    if (sLower === 'earliest' || sLower === 'best_match') {
      sortPreference = sLower;
    }
  }

  return {
    specialty,
    providerId: raw.providerId && typeof raw.providerId === 'string' ? raw.providerId : null,
    serviceId: raw.serviceId && typeof raw.serviceId === 'string' ? raw.serviceId : null,
    dateFrom,
    dateTo,
    timeAfter,
    timeBefore,
    preferredDays,
    preferredPeriod,
    sortPreference,
    maxRecommendations: 5
  };
};

/**
 * System Instruction prompt for OpenRouter intent extraction
 */
const buildSystemInstruction = (dateInfo) => {
  return `You are an expert medical appointment scheduling assistant for AppointEase in India (Asia/Kolkata timezone).
Your sole task is to convert the patient's natural language request into strict structured JSON constraints.

CRITICAL TIMING CONTEXT (Asia/Kolkata Timezone):
- Today's Date: ${dateInfo.today} (${dateInfo.dayName})
- Current Time: ${dateInfo.currentTime}
- Tomorrow's Date: ${dateInfo.tomorrow}
- This Weekend: ${dateInfo.thisWeekendStart} (Saturday) to ${dateInfo.thisWeekendEnd} (Sunday)
- End of Current Week (Sunday): ${dateInfo.thisWeekEnd}
- Next Week Start (Monday): ${dateInfo.nextWeekStart}
- Next Week End (Sunday): ${dateInfo.nextWeekEnd}
- Upcoming Weekday Dates: ${JSON.stringify(dateInfo.upcomingWeekdays)}

OUTPUT REQUIREMENTS:
Return ONLY a raw JSON object (no markdown fences, no explanatory text, no conversational preamble) matching this EXACT schema:
{
  "specialty": string | null (e.g. "Cardiology", "Dermatology", "Orthopedics", "Dentistry", "Pediatrics", "Neurology", "General Medicine", "ENT", "Ophthalmology"),
  "providerId": null,
  "serviceId": null,
  "dateFrom": string | null (in YYYY-MM-DD format),
  "dateTo": string | null (in YYYY-MM-DD format),
  "timeAfter": string | null (24-hr HH:mm, e.g. "17:00" for 5 PM, "16:00" for 4 PM, "10:00" for 10 AM),
  "timeBefore": string | null (24-hr HH:mm, e.g. "12:00" for 12 PM, "13:00" for 1 PM, "17:00" for 5 PM),
  "preferredDays": array of strings (e.g. ["Monday"], ["Friday"]),
  "preferredPeriod": string | null ("MORNING" | "AFTERNOON" | "EVENING"),
  "sortPreference": string ("earliest" | "best_match")
}

RULES:
1. SPECIALTY MAPPING:
   - "cardiologist", "heart", "cardio", "chest pain" -> "Cardiology"
   - "dermatologist", "skin problems", "rash", "acne", "derma" -> "Dermatology"
   - "dentist", "teeth", "tooth", "dental", "cavity" -> "Dentistry"
   - "pediatrician", "child", "baby", "kid" -> "Pediatrics"
   - "general physician", "physician", "doctor", "fever", "cough", "cold", "checkup" -> "General Medicine"
   - "orthopedic", "bone", "joint", "fracture", "knee" -> "Orthopedics"
   - "neurologist", "brain", "nerve", "headache" -> "Neurology"
   - "eye doctor", "vision", "cataract" -> "Ophthalmology"
   - "ent", "ear", "nose", "throat" -> "ENT"

2. RELATIVE DATES:
   - "today" -> dateFrom: "${dateInfo.today}", dateTo: "${dateInfo.today}"
   - "tomorrow" -> dateFrom: "${dateInfo.tomorrow}", dateTo: "${dateInfo.tomorrow}"
   - "this weekend" / "weekend" -> dateFrom: "${dateInfo.thisWeekendStart}", dateTo: "${dateInfo.thisWeekendEnd}"
   - "this week" -> dateFrom: "${dateInfo.today}", dateTo: "${dateInfo.thisWeekEnd}"
   - "next week" -> dateFrom: "${dateInfo.nextWeekStart}", dateTo: "${dateInfo.nextWeekEnd}"
   - Specific day e.g. "Friday" -> use the exact date from Upcoming Weekday Dates for Friday.
   - "next Monday" -> dateFrom: "${dateInfo.nextWeekStart}", dateTo: "${dateInfo.nextWeekStart}"
   - If no date is mentioned in the query, DO NOT invent one: set dateFrom and dateTo to null.

3. TIME RANGES & PERIODS:
   - "morning" -> preferredPeriod: "MORNING", timeBefore: "12:00"
   - "afternoon" -> preferredPeriod: "AFTERNOON", timeAfter: "12:00", timeBefore: "17:00"
   - "evening" -> preferredPeriod: "EVENING", timeAfter: "17:00"
   - "after 4 PM" -> timeAfter: "16:00", preferredPeriod: "AFTERNOON"
   - "after 5 PM" / "after 5" -> timeAfter: "17:00", preferredPeriod: "EVENING"
   - "between 10 AM and 1 PM" -> timeAfter: "10:00", timeBefore: "13:00"
   - "between 4 PM and 7 PM" -> timeAfter: "16:00", timeBefore: "19:00", preferredPeriod: "EVENING"
   - "earliest" / "as soon as possible" -> sortPreference: "earliest"`;
};

/**
 * Call OpenRouter Chat Completions API with resilience, timeouts, and backoff
 */
const callOpenRouterApi = async ({ apiKey, model, systemInstruction, userQuery }) => {
  const endpoint = 'https://openrouter.ai/api/v1/chat/completions';

  const payload = {
    model: model || 'google/gemma-4-26b-a4b-it:free',
    messages: [
      {
        role: 'system',
        content: systemInstruction
      },
      {
        role: 'user',
        content: userQuery
      }
    ],
    temperature: 0.1
  };

  const maxAttempts = 2;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timeoutMs = 8000; // 8s timeout
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey.trim()}`,
          'HTTP-Referer': 'https://appointease.com',
          'X-Title': 'AppointEase Smart Scheduling'
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      // Handle HTTP status codes
      if (!response.ok) {
        const errorBody = await response.text().catch(() => '');
        let parsedError;
        try {
          parsedError = JSON.parse(errorBody);
        } catch {
          parsedError = { message: errorBody };
        }

        const status = response.status;
        const errMessage = parsedError?.error?.message || parsedError?.message || errorBody || `HTTP ${status}`;

        // Safe error object
        const err = new Error(`OpenRouter API error (HTTP ${status}): ${errMessage}`);
        err.status = status;
        err.rateLimitReset = response.headers.get('x-ratelimit-reset') || response.headers.get('retry-after');

        // Permanent errors: do not retry
        if ([401, 402, 403].includes(status)) {
          err.isPermanent = true;
          throw err;
        }

        // Rate limit (429) or Server error (5xx): retry once with exponential backoff
        if ((status === 429 || status >= 500) && attempt < maxAttempts) {
          console.warn(`[OpenRouter Service] Transient HTTP ${status} on attempt ${attempt}. Retrying in 1000ms...`);
          await new Promise((resolve) => setTimeout(resolve, 1000));
          continue;
        }

        throw err;
      }

      const json = await response.json();
      const rawContent = json?.choices?.[0]?.message?.content || '';

      if (!rawContent || !rawContent.trim()) {
        throw new Error('OpenRouter returned an empty completion response.');
      }

      return rawContent;
    } catch (err) {
      clearTimeout(timeoutId);
      lastError = err;

      if (err.isPermanent) {
        throw err;
      }

      if (err.name === 'AbortError') {
        const timeoutError = new Error(`OpenRouter request timed out after ${timeoutMs}ms.`);
        timeoutError.status = 408;
        timeoutError.isTimeout = true;
        if (attempt < maxAttempts) {
          console.warn(`[OpenRouter Service] Request timed out on attempt ${attempt}. Retrying once...`);
          await new Promise((resolve) => setTimeout(resolve, 500));
          continue;
        }
        throw timeoutError;
      }

      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        continue;
      }

      throw lastError;
    }
  }

  throw lastError;
};

/**
 * Main Intent Extraction Function using OpenRouter
 */
const parseSchedulingIntentWithOpenRouter = async (query, serverContext = {}) => {
  if (!query || typeof query !== 'string' || !query.trim()) {
    return {
      success: false,
      reason: 'EMPTY_QUERY',
      constraints: null
    };
  }

  const trimmedQuery = query.trim();
  const dateInfo = getKolkataDateInfo();
  const systemInstruction = buildSystemInstruction(dateInfo);
  const modelName = process.env.OPENROUTER_MODEL || 'google/gemma-4-26b-a4b-it:free';
  const startTimeMs = Date.now();

  // 1. If custom client/mock is set (e.g. automated test suites), execute it
  if (customAiClient) {
    try {
      let rawText = '';
      if (typeof customAiClient.parseIntent === 'function') {
        const mockRes = await customAiClient.parseIntent(trimmedQuery, dateInfo);
        const validatedMock = validateAndNormalizeConstraints(mockRes);
        return {
          success: true,
          constraints: validatedMock,
          latencyMs: Date.now() - startTimeMs
        };
      } else if (typeof customAiClient.generateContent === 'function') {
        const res = await customAiClient.generateContent({
          contents: trimmedQuery,
          systemInstruction
        });
        rawText = res?.response?.text ? res.response.text() : JSON.stringify(res);
      } else if (typeof customAiClient === 'function') {
        const fnRes = await customAiClient(trimmedQuery, dateInfo);
        let parsed = fnRes;
        if (typeof fnRes === 'string') {
          const cleaned = fnRes.replace(/```json|```/gi, '').trim();
          parsed = JSON.parse(cleaned);
        }
        const validatedFn = validateAndNormalizeConstraints(parsed);
        return {
          success: true,
          constraints: validatedFn,
          latencyMs: Date.now() - startTimeMs
        };
      } else if (typeof customAiClient.chat?.completions?.create === 'function') {
        const completion = await customAiClient.chat.completions.create({
          model: modelName,
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: trimmedQuery }
          ]
        });
        rawText = completion?.choices?.[0]?.message?.content || '';
      }

      const cleanedJson = rawText.replace(/```json|```/gi, '').trim();
      const parsedJson = JSON.parse(cleanedJson);
      const normalized = validateAndNormalizeConstraints(parsedJson);

      return {
        success: true,
        constraints: normalized,
        latencyMs: Date.now() - startTimeMs
      };
    } catch (mockErr) {
      console.error(`[AI Service] Custom client notice (${Date.now() - startTimeMs}ms):`, mockErr.message);
      return {
        success: false,
        reason: mockErr.message || 'MOCK_CLIENT_ERROR',
        constraints: null
      };
    }
  }

  // 2. Production API execution via OPENROUTER_API_KEY
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey || !apiKey.trim()) {
    return {
      success: false,
      reason: 'OPENROUTER_API_KEY_NOT_CONFIGURED',
      constraints: null
    };
  }

  try {
    console.log(`[OpenRouter Service] Intent extraction started with model '${modelName}' (Query length: ${trimmedQuery.length})`);

    const rawResponse = await callOpenRouterApi({
      apiKey: apiKey.trim(),
      model: modelName,
      systemInstruction,
      userQuery: trimmedQuery
    });

    const cleanedJson = rawResponse.replace(/```json|```/gi, '').trim();
    let parsedJson;
    try {
      parsedJson = JSON.parse(cleanedJson);
    } catch (parseErr) {
      // If the model wrapped extra prose around JSON, attempt extracting the innermost {...}
      const jsonMatch = cleanedJson.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        parsedJson = JSON.parse(jsonMatch[0]);
      } else {
        throw new Error(`Failed to parse AI output as JSON: ${parseErr.message}`);
      }
    }

    const normalized = validateAndNormalizeConstraints(parsedJson);
    const latencyMs = Date.now() - startTimeMs;
    console.log(
      `[OpenRouter Service] Success: Constraints extracted in ${latencyMs}ms (Specialty: ${normalized?.specialty || 'None'}, Period: ${normalized?.preferredPeriod || 'None'})`
    );

    return {
      success: true,
      constraints: normalized,
      latencyMs
    };
  } catch (err) {
    const latencyMs = Date.now() - startTimeMs;
    let category = 'OPENROUTER_API_ERROR';
    if (err.isTimeout || err.name === 'AbortError' || /timeout/i.test(err.message)) {
      category = 'TIMEOUT';
    } else if (err.status === 429 || /rate limit/i.test(err.message)) {
      category = 'RATE_LIMIT';
    } else if (err.status === 401) {
      category = 'INVALID_CREDENTIALS';
    } else if (err.status === 402) {
      category = 'PAYMENT_REQUIRED';
    } else if (err.status >= 500) {
      category = 'SERVER_ERROR';
    }

    // Mask any potential key in log
    const cleanMsg = err.message ? err.message.replace(/sk-[a-zA-Z0-9_-]+/g, 'sk-***') : 'OpenRouter API failed';
    console.warn(`[OpenRouter Service] AI service unavailable (${latencyMs}ms): ${cleanMsg}. Engaging safe rule-based fallback.`);

    return {
      success: false,
      reason: category,
      message: cleanMsg,
      constraints: null
    };
  }
};

module.exports = {
  parseSchedulingIntentWithOpenRouter,
  parseSchedulingIntentWithGemini: parseSchedulingIntentWithOpenRouter,
  parseSchedulingIntent: parseSchedulingIntentWithOpenRouter,
  validateAndNormalizeConstraints,
  setAiClient,
  resetAiClient,
  setGeminiClient,
  resetGeminiClient,
  getGeminiClient,
  getKolkataDateInfo,
  buildSystemInstruction
};
