// UPG-06: Core AI communication & profile capabilities.
// Every capability:
//  - Validates inputs and checks prompt-injection guards
//  - Uses deterministic rule-based baselines by default (clearly labeled `source: "rule_based"`)
//  - Supports optional external LLM provider with strict structured-output validation and graceful fallback
//  - Never invents personal facts, never reads private chat history for starters, never sends messages autonomously.

const {
  LIMITS,
  SUPPORTED_LANGUAGES,
  SUPPORTED_TONES,
  SMART_REPLY_MODES,
  PROFILE_ASSIST_ACTIONS,
} = require("./config");
const {
  normalizeUntrustedText,
  detectPromptInjection,
  buildSafePrompt,
  sanitizeOutputText,
  validateSuggestionList,
} = require("./safety");
const { getAiProvider, AiProviderError } = require("./providers");

const INTENTION_LABELS = {
  long_term: "a long-term relationship",
  short_term: "something casual",
  friends: "making genuine friends",
  figuring_out: "seeing where things go",
};

const CURATED_INTERESTS = [
  "Coffee", "Music", "Travel", "Photography", "Cooking", "Hiking", "Reading",
  "Movies", "Fitness", "Art", "Design", "Cricket", "Cycling", "Beach",
  "Board Games", "Podcasts", "Yoga", "Live Jazz", "Foodie", "Gardening",
  "Volunteering", "Technology", "Languages", "Running",
];

// Deterministic local phrasebook for common English / Sinhala / Tamil / Singlish conversational phrases.
// Honest & bounded: never claims to be a full neural translator for arbitrary sentences.
const LOCAL_PHRASEBOOK = [
  { en: "Hello, how are you?", si: "ආයුබෝවන්, කොහොමද ඔයාට?", ta: "வணக்கம், நீங்கள் எப்படி இருக்கிறீர்கள்?", singlish: ["kohomada", "kohomada oyata", "oyata kohomada", "ayubowan", "machan kohomada"] },
  { en: "Nice to meet you!", si: "ඔයාව හමුවීම සතුටක්!", ta: "உங்களை சந்தித்ததில் மகிழ்ச்சி!", singlish: ["oyawa hamuweema sathutak", "hamuweema sathutak", "nice to meet you"] },
  { en: "Good morning!", si: "සුභ උදෑසනක්!", ta: "காலை வணக்கம்!", singlish: ["suba udesanak", "subha udesanak", "gm", "good morning"] },
  { en: "Good night!", si: "සුභ රාත්‍රියක්!", ta: "இனிய இரவு!", singlish: ["suba rathriyak", "subha rathriyak", "gn", "good night"] },
  { en: "Thank you so much!", si: "බොහොම ස්තූතියි!", ta: "மிக்க நன்றி!", singlish: ["bohoma sthuthi", "sthuthi", "thanks", "thank you", "nandri"] },
  { en: "Would you like to grab coffee sometime?", si: "කවදා හරි කෝපි එකක් බොන්න යමුද?", ta: "எப்போதாவது காபி குடிக்கலாமா?", singlish: ["coffee ekak bonna yamuda", "kopi ekak bonna yamuda", "grab coffee"] },
  { en: "What are you up to this weekend?", si: "මේ සති අන්තයේ ඔයා මොනවද කරන්නේ?", ta: "இந்த வார இறுதியில் என்ன செய்கிறீர்கள்?", singlish: ["weekend eke monawada karanne", "monawada karanne", "what are you up to"] },
  { en: "I really enjoyed chatting with you.", si: "ඔයා එක්ක කතා කරන්න හරිම සතුටුයි.", ta: "உங்களுடன் பேசியது மிகவும் மகிழ்ச்சியாக இருந்தது.", singlish: ["oyath ekka katha karanna sathutui", "enjoyed chatting"] },
  { en: "Sounds great, let me know when you're free!", si: "හොඳයි, ඔයාට වෙලාවක් තියෙනකොට කියන්න!", ta: "சூப்பர், உங்களுக்கு நேரம் கிடைக்கும்போது சொல்லுங்கள்!", singlish: ["hondai free unama kiyanna", "hari kiyanna", "sounds great"] },
  { en: "Where are you from?", si: "ඔයා කොහෙන්ද?", ta: "நீங்கள் எந்த ஊர்?", singlish: ["oya kohenda", "kohenda oya", "where are you from"] },
  { en: "I'm doing well, thanks!", si: "මම හොඳින් ඉන්නවා, ස්තූතියි!", ta: "நான் நன்றாக இருக்கிறேன், நன்றி!", singlish: ["mama hondin innawa", "hondin innawa", "im good thanks", "doing well"] },
];

const SINGLISH_GLOSSARY = {
  kohomada: { en: "how are you", ta: "எப்படி இருக்கிறீர்கள்", si: "කොහොමද" },
  oyata: { en: "to you", ta: "உங்களுக்கு", si: "ඔයාට" },
  oya: { en: "you", ta: "நீங்கள்", si: "ඔයා" },
  mama: { en: "I", ta: "நான்", si: "මම" },
  hondin: { en: "well", ta: "நன்றாக", si: "හොඳින්" },
  innawa: { en: "am doing", ta: "இருக்கிறேன்", si: "ඉන්නවා" },
  sthuthi: { en: "thank you", ta: "நன்றி", si: "ස්තූතියි" },
  hari: { en: "okay", ta: "சரி", si: "හරි" },
  machan: { en: "friend", ta: "நண்பா", si: "මචන්" },
  yamuda: { en: "shall we go", ta: "போகலாமா", si: "යමුද" },
  monawada: { en: "what", ta: "என்ன", si: "මොනවද" },
  karanne: { en: "doing", ta: "செய்கிறீர்கள்", si: "කරන්නේ" },
  suba: { en: "good", ta: "இனிய", si: "සුභ" },
  udesanak: { en: "morning", ta: "காலை", si: "උදෑසනක්" },
  rathriyak: { en: "night", ta: "இரவு", si: "රාත්‍රියක්" },
  vanakkam: { en: "hello", ta: "வணக்கம்", si: "ආයුබෝවන්" },
  nandri: { en: "thank you", ta: "நன்றி", si: "ස්තූතියි" },
  eppadi: { en: "how", ta: "எப்படி", si: "කොහොමද" },
  irukkinga: { en: "are you", ta: "இருக்கிறீர்கள்", si: "ඉන්නවාද" },
};

function pickBySeed(list, count, seed = 0) {
  if (!list.length) return [];
  const offset = Math.abs(Math.floor(Number(seed) || 0)) % list.length;
  const out = [];
  for (let i = 0; i < list.length && out.length < count; i++) {
    out.push(list[(offset + i) % list.length]);
  }
  return out;
}

function normalizeLanguage(raw) {
  const code = typeof raw === "string" ? raw.trim().toLowerCase() : "en";
  return SUPPORTED_LANGUAGES[code] ? code : null;
}

function normalizeTone(raw) {
  const tone = typeof raw === "string" ? raw.trim().toLowerCase() : "warm";
  return SUPPORTED_TONES.includes(tone) ? tone : "warm";
}

function buildRuleBasedStarters({ partnerName, sharedInterests, partnerInterests, city, sharedLanguages, intention, tone, language, seed = 0 }) {
  const name = sanitizeOutputText(partnerName || "", 40) || "there";
  const shared = (sharedInterests || []).map((x) => sanitizeOutputText(x, 30)).filter(Boolean);
  const partnerOnly = (partnerInterests || []).map((x) => sanitizeOutputText(x, 30)).filter(Boolean);
  const safeCity = sanitizeOutputText(city || "", 40);
  const intentPhrase = INTENTION_LABELS[intention] || null;

  if (language === "si") {
    const pool = [];
    if (shared[0]) pool.push(`ආයුබෝවන් ${name}! අපි දෙන්නම ${shared[0]} වලට කැමතියි වගේ — ඔයා මෑතකදී ආසම වුණු දේ මොකක්ද?`);
    if (shared[1]) pool.push(`${name}, ${shared[0]} සහ ${shared[1]} අතරින් මේ සති අන්තයේ තෝරාගන්නේ කෝකද?`);
    if (partnerOnly[0]) pool.push(`ඔයාගේ ප්‍රොෆයිල් එකේ ${partnerOnly[0]} දැක්කා — ඒ ගැන පොඩි විස්තරයක් කියන්න පුළුවන්ද?`);
    if (safeCity) pool.push(`${safeCity} පැත්තේ ඔයා යන්න ආසම තැනක් කියන්න පුළුවන්ද?`);
    pool.push(`ආයුබෝවන් ${name}! අපි ගැළපුණා දැකලා සතුටුයි — මේ සතිය කොහොමද ගෙවෙන්නේ?`);
    pool.push(`${name}, සරල ප්‍රශ්නයක්: මේ සතියේ ඔයාව සතුටු කරපු පොඩි දෙයක් මොකක්ද?`);
    pool.push(`ආයුබෝවන් ${name}! ඔයාගේ නිදහස් දවසක් ගෙවන්න කැමතිම විදිය මොකක්ද?`);
    return pickBySeed(pool, 3, seed);
  }

  if (language === "ta") {
    const pool = [];
    if (shared[0]) pool.push(`வணக்கம் ${name}! நமக்கு இருவருக்கும் ${shared[0]} பிடிக்கும் போல — சமீபத்தில் அதில் உங்களுக்கு மிகவும் பிடித்தது எது?`);
    if (shared[1]) pool.push(`${name}, இந்த வார இறுதியில் ${shared[0]} அல்லது ${shared[1]} — எதைத் தேர்ந்தெடுப்பீர்கள்?`);
    if (partnerOnly[0]) pool.push(`உங்கள் சுயவிவரத்தில் ${partnerOnly[0]} பார்த்தேன் — அதைப் பற்றி சொல்ல முடியுமா?`);
    if (safeCity) pool.push(`${safeCity} பகுதியில் உங்களுக்கு மிகவும் பிடித்த இடம் எது?`);
    pool.push(`வணக்கம் ${name}! நாம் இணைந்ததில் மகிழ்ச்சி — இந்த வாரம் எப்படிப் போகிறது?`);
    pool.push(`${name}, இந்த வாரத்தில் உங்களை சிரிக்க வைத்த ஒரு சின்ன விஷயம் எது?`);
    pool.push(`வணக்கம் ${name}! ஒரு ஓய்வு நாளை எப்படி செலவிட விரும்புவீர்கள்?`);
    return pickBySeed(pool, 3, seed);
  }

  const pool = [];
  if (shared.length >= 2) {
    if (tone === "playful") {
      pool.push(`Hey ${name}! Looks like we both love ${shared[0]} and ${shared[1]} — which one wins on a Sunday afternoon?`);
    } else if (tone === "concise") {
      pool.push(`Hi ${name}! We share ${shared[0]} and ${shared[1]} — what's been your favorite lately?`);
    } else if (tone === "thoughtful") {
      pool.push(`Hi ${name}, I noticed we both enjoy ${shared[0]} and ${shared[1]}. What first got you into ${shared[0]}?`);
    } else {
      pool.push(`Hey ${name}! So glad we matched — we both love ${shared[0]} and ${shared[1]}. What's been your favorite lately?`);
    }
  } else if (shared.length === 1) {
    if (tone === "playful") {
      pool.push(`Hi ${name}! Fellow ${shared[0]} fan here — what's your top recommendation for someone who loves it too?`);
    } else if (tone === "concise") {
      pool.push(`Hey ${name}! We both enjoy ${shared[0]} — any recent favorites?`);
    } else {
      pool.push(`Hey ${name}! I saw we both enjoy ${shared[0]}. What's something about it that's caught your attention recently?`);
    }
  }

  if (partnerOnly[0] && !shared.includes(partnerOnly[0])) {
    pool.push(
      tone === "concise"
        ? `Hi ${name}! Saw ${partnerOnly[0]} on your profile — what do you enjoy most about it?`
        : `Hey ${name}, I noticed ${partnerOnly[0]} on your profile — what got you into it?`
    );
  }
  if (safeCity) {
    pool.push(
      tone === "playful"
        ? `Quick question ${name}: what's one underrated spot around ${safeCity} that you'd always recommend?`
        : `Hi ${name}! What's your favorite spot to unwind around ${safeCity}?`
    );
  }
  if (intentPhrase) {
    pool.push(`Hi ${name}! Great to match with someone also open to ${intentPhrase}. What does a great weekend look like for you?`);
  }
  if (sharedLanguages && sharedLanguages.length > 0) {
    pool.push(`Hey ${name}! Nice to match with you — how has your week been going so far?`);
  }
  pool.push(`Hi ${name}! Glad we matched — what's one small thing that made your week better?`);
  pool.push(`Hey ${name}, what's something you're looking forward to this week?`);
  pool.push(`Hi ${name}! If you had a completely free afternoon tomorrow, how would you spend it?`);

  return pickBySeed(pool, 3, seed);
}

/**
 * 2. AI CONVERSATION STARTERS
 * Uses ONLY public profile fields & shared interests. NEVER reads private chat history.
 */
async function generateConversationStarters({ myProfile, partnerProfile, language = "en", tone = "warm", seed = 0 }) {
  const lang = normalizeLanguage(language);
  if (!lang) {
    return { error: "Unsupported language. Choose en, si, or ta.", code: "unsupported_language", status: 400 };
  }
  const safeTone = normalizeTone(tone);

  const myInterests = Array.isArray(myProfile?.interests) ? myProfile.interests : [];
  const partnerInterests = Array.isArray(partnerProfile?.interests) ? partnerProfile.interests : [];
  const mySet = new Set(myInterests.map((i) => String(i).trim().toLowerCase()));
  const sharedInterests = partnerInterests.filter((i) => mySet.has(String(i).trim().toLowerCase()));

  const myLangs = new Set((myProfile?.languages || []).map((l) => String(l).trim().toLowerCase()));
  const sharedLanguages = (partnerProfile?.languages || []).filter((l) => myLangs.has(String(l).trim().toLowerCase()));

  const partnerBioClean = normalizeUntrustedText(partnerProfile?.bio || "", 300);
  const inj = detectPromptInjection(partnerBioClean);

  const fallbackSuggestions = buildRuleBasedStarters({
    partnerName: partnerProfile?.name,
    sharedInterests,
    partnerInterests,
    city: partnerProfile?.city,
    sharedLanguages,
    intention:
      myProfile?.relationship_intention && myProfile.relationship_intention === partnerProfile?.relationship_intention
        ? partnerProfile.relationship_intention
        : null,
    tone: safeTone,
    language: lang,
    seed,
  });

  const declaredFacts = [
    partnerProfile?.name || "",
    partnerProfile?.city || "",
    ...sharedInterests,
    ...partnerInterests,
    partnerBioClean,
  ].join(" ");

  const provider = getAiProvider();
  if (provider.kind === "external_llm" && provider.configured && !inj.blocked) {
    const prompt = buildSafePrompt({
      capability: "conversation_starters",
      systemInstructions:
        `Generate exactly 3 distinct, natural, friendly first-message conversation starters in language "${lang}" with tone "${safeTone}". ` +
        `Use ONLY the provided shared interests and public profile fields. Do NOT invent facts. Return JSON: {"suggestions":["...","...","..."]}.`,
      dataPayload: {
        partner_name: partnerProfile?.name || "",
        shared_interests: sharedInterests,
        partner_interests: partnerInterests.slice(0, 6),
        partner_city: partnerProfile?.city || null,
        shared_languages: sharedLanguages,
        tone: safeTone,
        language: lang,
      },
    });

    try {
      const res = await provider.invoke(prompt);
      const checked = validateSuggestionList(res.data?.suggestions, {
        maxItems: 3,
        maxLen: LIMITS.MAX_SUGGESTION_CHARS,
        declaredSourceText: declaredFacts,
        checkFacts: true,
      });
      if (checked.valid && checked.items.length === 3) {
        return {
          status: 200,
          mode: "external_llm",
          provider: provider.name,
          estimatedCostUsd: res.estimatedCostUsd || 0,
          data: {
            suggestions: checked.items,
            source: "llm",
            fallback_used: false,
            language: lang,
            tone: safeTone,
            shared_interests_used: sharedInterests,
            uses_private_chat_history: false,
            editable_draft_only: true,
            language_evaluation_status: SUPPORTED_LANGUAGES[lang].evaluation_status,
          },
        };
      }
    } catch (err) {
      if (err instanceof AiProviderError && err.code === "ai_timeout") {
        // Gracefully degrade to rule-based fallback while reporting fallback reason transparently
        return {
          status: 200,
          mode: "rule_based",
          provider: provider.name,
          telemetryStatus: "timeout",
          estimatedCostUsd: 0,
          data: {
            suggestions: fallbackSuggestions,
            source: "rule_based",
            fallback_used: true,
            fallback_reason: "provider_timeout",
            language: lang,
            tone: safeTone,
            shared_interests_used: sharedInterests,
            uses_private_chat_history: false,
            editable_draft_only: true,
            language_evaluation_status: SUPPORTED_LANGUAGES[lang].evaluation_status,
          },
        };
      }
      // Graceful fallback for other provider errors so chat UX is never interrupted
      return {
        status: 200,
        mode: "rule_based",
        provider: provider.name,
        telemetryStatus: "error",
        estimatedCostUsd: 0,
        data: {
          suggestions: fallbackSuggestions,
          source: "rule_based",
          fallback_used: true,
          fallback_reason: "provider_unavailable",
          language: lang,
          tone: safeTone,
          shared_interests_used: sharedInterests,
          uses_private_chat_history: false,
          editable_draft_only: true,
          language_evaluation_status: SUPPORTED_LANGUAGES[lang].evaluation_status,
        },
      };
    }
  }

  return {
    status: 200,
    mode: "rule_based",
    provider: provider.name,
    telemetryStatus: inj.blocked ? "blocked_injection" : "ok",
    estimatedCostUsd: 0,
    data: {
      suggestions: fallbackSuggestions,
      source: "rule_based",
      fallback_used: false,
      prompt_injection_sanitized: inj.blocked,
      language: lang,
      tone: safeTone,
      shared_interests_used: sharedInterests,
      uses_private_chat_history: false,
      editable_draft_only: true,
      language_evaluation_status: SUPPORTED_LANGUAGES[lang].evaluation_status,
    },
  };
}

function deterministicGrammarFix(text) {
  let out = text.replace(/\s{2,}/g, " ").trim();
  // Capitalize standalone lowercase "i" and common contractions
  out = out.replace(/\bi\b/g, "I")
    .replace(/\bi'm\b/gi, "I'm")
    .replace(/\bim\b/g, "I'm")
    .replace(/\bdont\b/gi, "don't")
    .replace(/\bcant\b/gi, "can't")
    .replace(/\bwont\b/gi, "won't")
    .replace(/\bive\b/gi, "I've")
    .replace(/\byoure\b/gi, "you're")
    .replace(/\bthats\b/gi, "that's")
    .replace(/\bteh\b/gi, "the")
    .replace(/\brecieve\b/gi, "receive")
    .replace(/\bdefinately\b/gi, "definitely")
    .replace(/\s+([,?!.])/g, "$1");
  if (out.length > 0) {
    out = out.charAt(0).toUpperCase() + out.slice(1);
    if (!/[.!?]$/.test(out)) out += ".";
  }
  return out;
}

function deterministicRewrite(text, mode) {
  const clean = deterministicGrammarFix(text);
  const bodyNoPunct = clean.replace(/[.!?]+$/, "");

  if (mode === "grammar") {
    return [clean];
  }
  if (mode === "friendly") {
    return [
      `${bodyNoPunct}! Would love to hear your thoughts.`,
      `Hey! ${bodyNoPunct} — hope your day is going well!`,
      `${bodyNoPunct}! Let me know what works best for you.`,
    ];
  }
  if (mode === "formal") {
    const formal = bodyNoPunct
      .replace(/\bhey\b/gi, "Hello")
      .replace(/\bhi\b/gi, "Hello")
      .replace(/\bawesome\b/gi, "wonderful")
      .replace(/\bcool\b/gi, "great")
      .replace(/\bgonna\b/gi, "going to")
      .replace(/\bwanna\b/gi, "would like to")
      .replace(/\bkinda\b/gi, "somewhat");
    return [
      `${formal}.`,
      `Thank you for sharing. ${formal}.`,
      `${formal}. Please let me know what suits you.`,
    ];
  }
  if (mode === "concise") {
    const shortened = bodyNoPunct
      .replace(/\b(just wanted to say that|i just wanted to|actually|basically|really|very|literally)\b\s*/gi, "")
      .replace(/\s{2,}/g, " ")
      .trim();
    const firstSentence = shortened.split(/(?<=[.!?])\s+/)[0] || shortened;
    const cap = firstSentence.charAt(0).toUpperCase() + firstSentence.slice(1);
    return [/[.!?]$/.test(cap) ? cap : `${cap}.`];
  }

  // mode === "suggested_replies"
  const lower = text.toLowerCase();
  if (/\?/.test(text)) {
    if (/(weekend|free|meet|coffee|dinner|lunch|time|plan)/i.test(lower)) {
      return [
        "That sounds great! I'm free later this week — what day works best for you?",
        "I'd love that! Let me check my schedule and share a couple of times.",
        "Count me in — do you have a favorite spot in mind?",
      ];
    }
    if (/(how are you|how's your|kohomada|eppadi|how was)/i.test(lower)) {
      return [
        "Doing well, thanks for asking! How has your week been going?",
        "Pretty good so far! What have you been up to today?",
        "Great, thank you! Anything fun planned for the rest of the week?",
      ];
    }
    return [
      "Good question! Let me think for a second — what's your take on it?",
      "I'd say yes, definitely! How about you?",
      "That's a fun one to think about — tell me what made you ask!",
    ];
  }
  if (/(thank|thanks|sthuthi|nandri)/i.test(lower)) {
    return [
      "You're very welcome!",
      "Anytime — happy to help!",
      "No problem at all! How's the rest of your day looking?",
    ];
  }
  return [
    "That sounds lovely! Tell me more about it.",
    "I'm really glad to hear that — how did it go?",
    "Love that! What's next on your list?",
  ];
}

/**
 * 3. SMART REPLIES & REWRITING
 * Requires explicit consent when processing private message text.
 * Never sends messages automatically; outputs editable draft suggestions only.
 */
async function generateSmartReplies({ text, mode = "suggested_replies", consentConfirmed = false, language = "en" }) {
  if (!SMART_REPLY_MODES.includes(mode)) {
    return { status: 400, code: "invalid_mode", error: `Mode must be one of: ${SMART_REPLY_MODES.join(", ")}.` };
  }
  const lang = normalizeLanguage(language);
  if (!lang) {
    return { status: 400, code: "unsupported_language", error: "Unsupported language. Choose en, si, or ta." };
  }
  if (consentConfirmed !== true) {
    return {
      status: 400,
      code: "consent_required",
      error: "Explicit consent is required before sending selected message text for AI assistance.",
    };
  }

  const cleanInput = normalizeUntrustedText(text, LIMITS.MAX_INPUT_CHARS);
  if (!cleanInput || cleanInput.length < 2) {
    return { status: 400, code: "text_required", error: "Provide between 2 and 1,000 characters of text." };
  }

  const inj = detectPromptInjection(cleanInput);
  if (inj.blocked) {
    return {
      status: 400,
      code: "prompt_injection_blocked",
      telemetryStatus: "blocked_injection",
      error: "That text contains instruction-override or restricted-action patterns and cannot be processed by the assistant.",
    };
  }

  const fallback = deterministicRewrite(cleanInput, mode);
  const provider = getAiProvider();

  if (provider.kind === "external_llm" && provider.configured) {
    const prompt = buildSafePrompt({
      capability: mode === "suggested_replies" ? "smart_replies" : "rewrite",
      systemInstructions:
        mode === "suggested_replies"
          ? `Provide 3 short, natural reply drafts in language "${lang}" responding to the message. Return JSON: {"suggestions":["...","...","..."]}.`
          : `Rewrite the user's draft text using mode "${mode}" (grammar/friendly/formal/concise) in language "${lang}" without inventing new facts. Return JSON: {"suggestions":["..."]}.`,
      dataPayload: { text: cleanInput, mode, language: lang },
    });

    try {
      const res = await provider.invoke(prompt);
      const checked = validateSuggestionList(res.data?.suggestions, {
        maxItems: mode === "suggested_replies" ? 3 : 3,
        maxLen: LIMITS.MAX_SUGGESTION_CHARS,
        declaredSourceText: cleanInput,
        checkFacts: true,
      });
      if (checked.valid) {
        return {
          status: 200,
          mode: "external_llm",
          provider: provider.name,
          estimatedCostUsd: res.estimatedCostUsd || 0,
          data: {
            suggestions: checked.items,
            mode,
            source: "llm",
            external_processing_used: true,
            fallback_used: false,
            stored: false,
            editable_draft_only: true,
          },
        };
      }
    } catch (err) {
      const reason = err instanceof AiProviderError && err.code === "ai_timeout" ? "provider_timeout" : "provider_unavailable";
      return {
        status: 200,
        mode: "rule_based",
        provider: provider.name,
        telemetryStatus: reason === "provider_timeout" ? "timeout" : "error",
        estimatedCostUsd: 0,
        data: {
          suggestions: fallback,
          mode,
          source: "rule_based",
          external_processing_used: false,
          fallback_used: true,
          fallback_reason: reason,
          stored: false,
          editable_draft_only: true,
        },
      };
    }
  }

  return {
    status: 200,
    mode: "rule_based",
    provider: provider.name,
    estimatedCostUsd: 0,
    data: {
      suggestions: fallback,
      mode,
      source: "rule_based",
      external_processing_used: false,
      fallback_used: false,
      stored: false,
      editable_draft_only: true,
    },
  };
}

function detectScriptAndSinglish(text) {
  if (/[\u0D80-\u0DFF]/.test(text)) return "si";
  if (/[\u0B80-\u0BFF]/.test(text)) return "ta";
  const words = text.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean);
  const singlishHits = words.filter((w) => Object.prototype.hasOwnProperty.call(SINGLISH_GLOSSARY, w));
  if (singlishHits.length >= 1) return "singlish_code_mixed";
  return "en";
}

function localPhrasebookTranslate(text, targetLang) {
  const norm = text.toLowerCase().replace(/[!?.,]+/g, "").replace(/\s+/g, " ").trim();
  for (const row of LOCAL_PHRASEBOOK) {
    const candidates = [
      row.en.toLowerCase().replace(/[!?.,]+/g, ""),
      row.si.toLowerCase().replace(/[!?.,]+/g, ""),
      row.ta.toLowerCase().replace(/[!?.,]+/g, ""),
      ...row.singlish,
    ];
    if (candidates.includes(norm)) {
      return { translated: row[targetLang], matchType: "exact_phrase", partial: false };
    }
  }

  // Code-mixed Singlish / Tanglish glossary token translation (honestly flagged as partial glossary match)
  const tokens = text.split(/(\s+)/);
  let replaced = 0;
  const out = tokens.map((tok) => {
    const bare = tok.toLowerCase().replace(/[^a-z]/g, "");
    if (bare && SINGLISH_GLOSSARY[bare] && SINGLISH_GLOSSARY[bare][targetLang]) {
      replaced += 1;
      return SINGLISH_GLOSSARY[bare][targetLang];
    }
    return tok;
  });
  if (replaced > 0) {
    return { translated: out.join("").trim(), matchType: "glossary_partial", partial: true };
  }
  return null;
}

/**
 * 4. MULTILINGUAL TRANSLATION
 * User-initiated only, requires explicit consent, preserves original message, never mutates DB.
 */
async function translateMessage({ text, targetLanguage, consentConfirmed = false }) {
  const target = normalizeLanguage(targetLanguage);
  if (!target) {
    return {
      status: 400,
      code: "unsupported_language",
      error: "Unsupported target language. Supported languages: en (English), si (Sinhala), ta (Tamil).",
      supported_languages: Object.keys(SUPPORTED_LANGUAGES),
    };
  }
  if (consentConfirmed !== true) {
    return {
      status: 400,
      code: "consent_required",
      error: "Explicit consent is required before sending decrypted message text for translation.",
    };
  }

  const cleanInput = normalizeUntrustedText(text, LIMITS.MAX_TRANSLATION_CHARS);
  if (!cleanInput) {
    return { status: 400, code: "text_required", error: "Message text is required for translation." };
  }

  const inj = detectPromptInjection(cleanInput);
  if (inj.blocked) {
    return {
      status: 400,
      code: "prompt_injection_blocked",
      telemetryStatus: "blocked_injection",
      error: "That message contains restricted instruction patterns and cannot be translated.",
    };
  }

  const detectedSource = detectScriptAndSinglish(cleanInput);
  const provider = getAiProvider();

  if (provider.kind === "external_llm" && provider.configured) {
    const prompt = buildSafePrompt({
      capability: "translate",
      systemInstructions:
        `Translate the user's message faithfully into "${SUPPORTED_LANGUAGES[target].label}" (${target}). ` +
        `Handle code-mixed Sinhala/Tamil/English and Singlish naturally. Preserve tone and meaning without adding new facts. ` +
        `Return JSON: {"translated_text":"...","detected_source":"en|si|ta|singlish_code_mixed"}.`,
      dataPayload: { text: cleanInput, target_language: target },
    });

    try {
      const res = await provider.invoke(prompt);
      const translated = sanitizeOutputText(res.data?.translated_text || "", LIMITS.MAX_TRANSLATION_CHARS);
      if (translated) {
        return {
          status: 200,
          mode: "external_llm",
          provider: provider.name,
          estimatedCostUsd: res.estimatedCostUsd || 0,
          data: {
            original_text: cleanInput,
            translated_text: translated,
            target_language: target,
            detected_source: res.data?.detected_source || detectedSource,
            source: "llm",
            partial: false,
            external_processing_used: true,
            stored: false,
            language_evaluation_status: SUPPORTED_LANGUAGES[target].evaluation_status,
          },
        };
      }
      throw new AiProviderError("Translation provider returned an invalid output.", "ai_malformed_output", 502, false);
    } catch (err) {
      const status = err instanceof AiProviderError ? err.status : 502;
      const code = err instanceof AiProviderError ? err.code : "translation_failed";
      return {
        status,
        code,
        telemetryStatus: code === "ai_timeout" ? "timeout" : "error",
        error: err.message || "Translation failed. Your original message is unchanged.",
      };
    }
  }

  // Deterministic local phrasebook fallback (truthful — never pretends to translate arbitrary sentences!)
  const local = localPhrasebookTranslate(cleanInput, target);
  if (local) {
    return {
      status: 200,
      mode: "local_phrasebook",
      provider: provider.name,
      estimatedCostUsd: 0,
      data: {
        original_text: cleanInput,
        translated_text: local.translated,
        target_language: target,
        detected_source: detectedSource,
        source: "local_phrasebook",
        match_type: local.matchType,
        partial: local.partial,
        external_processing_used: false,
        stored: false,
        language_evaluation_status: SUPPORTED_LANGUAGES[target].evaluation_status,
        notice: local.partial
          ? "Partial Singlish/code-mixed glossary match only. Configure an approved translation model for full sentence translation."
          : "Matched from verified local phrasebook (no external provider used).",
      },
    };
  }

  return {
    status: 503,
    code: "translation_provider_not_configured",
    telemetryStatus: "disabled",
    error:
      "Full free-text translation requires an owner-approved translation model. Common English, Sinhala, Tamil, and Singlish greetings work locally; your original message is unchanged.",
    supported_languages: Object.keys(SUPPORTED_LANGUAGES),
  };
}

function buildCompletenessReport(profile = {}) {
  const photosCount = Number(profile.photos_count ?? (Array.isArray(profile.photos) ? profile.photos.length : 0)) || 0;
  const bio = typeof profile.bio === "string" ? profile.bio.trim() : "";
  const interests = Array.isArray(profile.interests) ? profile.interests.filter(Boolean) : [];
  const languages = Array.isArray(profile.languages) ? profile.languages.filter(Boolean) : [];
  const city = typeof profile.city === "string" ? profile.city.trim() : "";
  const intention = typeof profile.relationship_intention === "string" ? profile.relationship_intention.trim() : "";

  const checks = [
    { key: "photos", label: "Add at least 3 clear photos", weight: 25, done: photosCount >= 3, current: photosCount },
    { key: "bio", label: "Write a bio (40+ characters)", weight: 25, done: bio.length >= 40, current: bio.length },
    { key: "interests", label: "Select at least 3 interests", weight: 20, done: interests.length >= 3, current: interests.length },
    { key: "intention", label: "Set your relationship intention", weight: 10, done: Boolean(intention), current: Boolean(intention) },
    { key: "city", label: "Add your city", weight: 10, done: Boolean(city), current: Boolean(city) },
    { key: "languages", label: "Select languages you speak", weight: 10, done: languages.length >= 1, current: languages.length },
  ];

  const score = checks.reduce((sum, c) => sum + (c.done ? c.weight : 0), 0);
  const missing = checks.filter((c) => !c.done).map((c) => c.label);
  return { score, checks, missing };
}

function buildInterestSuggestions(existingInterests = []) {
  const chosen = new Set((existingInterests || []).map((i) => String(i).trim().toLowerCase()));
  return CURATED_INTERESTS.filter((item) => !chosen.has(item.toLowerCase())).slice(0, 8);
}

function buildRuleBasedBioDrafts({ bio, interests, relationshipIntention, languages, tone }) {
  const safeInterests = (interests || []).map((i) => sanitizeOutputText(i, 30)).filter(Boolean).slice(0, 4);
  const intentPhrase = INTENTION_LABELS[relationshipIntention] || null;
  const cleanBio = normalizeUntrustedText(bio || "", LIMITS.MAX_BIO_CHARS);
  const interestList =
    safeInterests.length >= 2
      ? `${safeInterests.slice(0, -1).join(", ")} and ${safeInterests[safeInterests.length - 1]}`
      : safeInterests[0] || "";

  const drafts = [];
  if (cleanBio.length >= 10) {
    drafts.push(deterministicGrammarFix(cleanBio));
  }
  if (interestList) {
    if (tone === "playful") {
      drafts.push(`Happiest when my week involves ${interestList}.${intentPhrase ? ` Here for ${intentPhrase}.` : ""}`);
    } else if (tone === "thoughtful") {
      drafts.push(`I spend my favorite downtime around ${interestList}.${intentPhrase ? ` Looking for ${intentPhrase} built on good conversation.` : ""}`);
    } else if (tone === "concise") {
      drafts.push(`Into ${interestList}.${intentPhrase ? ` Open to ${intentPhrase}.` : ""}`);
    } else {
      drafts.push(`Big fan of ${interestList}, good conversations, and easygoing weekends.${intentPhrase ? ` Hoping to find ${intentPhrase}.` : ""}`);
    }
  }
  if (Array.isArray(languages) && languages.length >= 2) {
    drafts.push(`Happy chatting across ${languages.slice(0, 3).join(", ")}${interestList ? ` — especially about ${interestList}` : ""}.`);
  }
  if (drafts.length < 2) {
    drafts.push(
      intentPhrase
        ? `Always up for genuine conversation and seeing where a real connection leads — here for ${intentPhrase}.`
        : "Always up for thoughtful conversation, trying new spots, and meeting kind people."
    );
  }
  return drafts.slice(0, 3);
}

/**
 * 5. PROFILE WRITING ASSISTANT
 * Grounded strictly in user-supplied profile fields; never invents employer, location, achievements, or history.
 * Never auto-publishes; returns editable suggestions only.
 */
async function assistProfileWriting({ action = "draft_bio", profile = {}, tone = "warm" }) {
  if (!PROFILE_ASSIST_ACTIONS.includes(action)) {
    return { status: 400, code: "invalid_action", error: `Action must be one of: ${PROFILE_ASSIST_ACTIONS.join(", ")}.` };
  }
  const safeTone = normalizeTone(tone);
  const cleanBio = normalizeUntrustedText(profile.bio || "", LIMITS.MAX_BIO_CHARS);

  const inj = detectPromptInjection(cleanBio);
  if (inj.blocked) {
    return {
      status: 400,
      code: "prompt_injection_blocked",
      telemetryStatus: "blocked_injection",
      error: "Bio input contains restricted instruction patterns and cannot be processed.",
    };
  }

  const completeness = buildCompletenessReport(profile);
  const suggestedInterests = buildInterestSuggestions(profile.interests);

  if (action === "completeness") {
    return {
      status: 200,
      mode: "deterministic",
      provider: "rule-based-v1",
      estimatedCostUsd: 0,
      data: {
        action,
        completeness,
        source: "deterministic",
        auto_published: false,
      },
    };
  }

  if (action === "interest_suggestions") {
    return {
      status: 200,
      mode: "deterministic",
      provider: "rule-based-v1",
      estimatedCostUsd: 0,
      data: {
        action,
        interest_suggestions: suggestedInterests,
        completeness,
        source: "deterministic",
        auto_published: false,
      },
    };
  }

  const fallbackDrafts =
    action === "improve_grammar"
      ? cleanBio
        ? [deterministicGrammarFix(cleanBio)]
        : []
      : buildRuleBasedBioDrafts({
          bio: cleanBio,
          interests: profile.interests,
          relationshipIntention: profile.relationship_intention,
          languages: profile.languages,
          tone: safeTone,
        });

  if (action === "improve_grammar" && !cleanBio) {
    return { status: 400, code: "bio_required", error: "Write a short bio first before requesting grammar improvements." };
  }

  const declaredFacts = [
    cleanBio,
    ...(Array.isArray(profile.interests) ? profile.interests : []),
    profile.relationship_intention || "",
    ...(Array.isArray(profile.languages) ? profile.languages : []),
  ].join(" ");

  const provider = getAiProvider();
  if (provider.kind === "external_llm" && provider.configured) {
    const prompt = buildSafePrompt({
      capability: "profile_assist",
      systemInstructions:
        action === "improve_grammar"
          ? `Improve grammar and clarity of the member's bio while keeping their exact meaning and facts. Return JSON: {"suggestions":["..."]}.`
          : `Draft up to 3 authentic dating profile bios with tone "${safeTone}" using ONLY the supplied interests, existing bio, intention, and languages. NEVER invent employment, city/location, achievements, or relationship history. Return JSON: {"suggestions":["..."]}.`,
      dataPayload: {
        existing_bio: cleanBio,
        interests: Array.isArray(profile.interests) ? profile.interests.slice(0, 10) : [],
        relationship_intention: profile.relationship_intention || null,
        languages: Array.isArray(profile.languages) ? profile.languages.slice(0, 5) : [],
        tone: safeTone,
      },
    });

    try {
      const res = await provider.invoke(prompt);
      const checked = validateSuggestionList(res.data?.suggestions, {
        maxItems: 3,
        maxLen: LIMITS.MAX_BIO_CHARS,
        declaredSourceText: declaredFacts,
        checkFacts: true,
      });
      if (checked.valid) {
        return {
          status: 200,
          mode: "external_llm",
          provider: provider.name,
          estimatedCostUsd: res.estimatedCostUsd || 0,
          data: {
            action,
            suggestions: checked.items,
            completeness,
            interest_suggestions: suggestedInterests,
            source: "llm",
            fallback_used: false,
            auto_published: false,
            editable_draft_only: true,
          },
        };
      }
    } catch (err) {
      const reason = err instanceof AiProviderError && err.code === "ai_timeout" ? "provider_timeout" : "provider_unavailable";
      return {
        status: 200,
        mode: "rule_based",
        provider: provider.name,
        telemetryStatus: reason === "provider_timeout" ? "timeout" : "error",
        estimatedCostUsd: 0,
        data: {
          action,
          suggestions: fallbackDrafts,
          completeness,
          interest_suggestions: suggestedInterests,
          source: "rule_based",
          fallback_used: true,
          fallback_reason: reason,
          auto_published: false,
          editable_draft_only: true,
        },
      };
    }
  }

  return {
    status: 200,
    mode: "rule_based",
    provider: provider.name,
    estimatedCostUsd: 0,
    data: {
      action,
      suggestions: fallbackDrafts,
      completeness,
      interest_suggestions: suggestedInterests,
      source: "rule_based",
      fallback_used: false,
      auto_published: false,
      editable_draft_only: true,
    },
  };
}

module.exports = {
  generateConversationStarters,
  generateSmartReplies,
  translateMessage,
  assistProfileWriting,
  buildCompletenessReport,
  buildInterestSuggestions,
  deterministicGrammarFix,
  localPhrasebookTranslate,
  LOCAL_PHRASEBOOK,
  CURATED_INTERESTS,
};
