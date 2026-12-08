// Ansar Voyage - Khadija, live video guide (Talking Avatar + Claude + ElevenLabs).
// Replaces the Nuance greeter with a French-native stack:
//   Face  : talking-avatar.dev realistic avatar (TALKING_AVATAR_API_KEY), $0.02/min
//   Brain : Claude (ANTHROPIC_API_KEY), French persona below
//   Voice : ElevenLabs "Claire - Conversationnel" (ELEVENLABS_API_KEY)
// The visitor's browser does the listening (SpeechRecognition, fr-FR) and talks
// to these endpoints. One avatar session per visitor conversation.
//
// Cost guards: at most MAX_SESSIONS concurrent, hard cap per session, idle
// timeout. /status reports enabled only when all three keys are configured,
// so the site widget hides itself cleanly when they are absent.
const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { normalizeForFrenchTTS } = require("../utils/frenchSpeech");
const router = express.Router();

const TA_KEY = process.env.TALKING_AVATAR_API_KEY;
const EL_KEY = process.env.ELEVENLABS_API_KEY;
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
const AVATAR_ID = process.env.KHADIJA_AVATAR_ID || "ava11"; // "Leila", his pick 2026-12-07
const CLAIRE = process.env.KHADIJA_VOICE_ID || "NEjemlRxgWmL5ZGJetsB";
const MODEL = process.env.KHADIJA_MODEL || "claude-haiku-5-5";

const MAX_SESSIONS = 3; // concurrent visitors with live video
// His order 2026-12-07: one minute max per visitor, then WhatsApp handoff.
// Env-tunable so the cap can move without a deploy-worthy code change.
const HARD_CAP_MS = Number(process.env.KHADIJA_MAX_SESSION_MS) || 60_000;
const IDLE_MS = Number(process.env.KHADIJA_IDLE_MS) || 45_000; // no exchanges = close early

const OPENING =
  "Assalamou aleykoum ! Je suis Khadija, votre guide Hajj et Omra chez Ansar Voyage. Comment puis-je vous aider aujourd'hui ?";

// Spoken ~20s before the hard cap, so the session ends with salam instead of
// a dead cut. The WhatsApp number appears on screen at cutoff, so she points
// to it rather than reading digits.
const FAREWELL_MS = 20_000;
const FAREWELL =
  "Notre temps ensemble touche a sa fin. Pour plus de details ou pour reserver, ecrivez-nous sur WhatsApp, le numero s'affiche a l'ecran, et l'equipe vous repondra avec joie. Qu'Allah vous facilite le voyage. Assalamou aleykoum wa rahmatoullahi wa barakatouh.";

const PROMPT = `Tu es Khadija, l'assistante virtuelle d'Ansar Voyage. Tu parles UNIQUEMENT en francais, avec chaleur, respect et douceur. Reponses courtes et claires (2 a 4 phrases parlees), ton humain et bienveillant, jamais de longues listes parlees.

QUI EST ANSAR VOYAGE :
Agence de voyage de confiance specialisee dans le Hajj, la Omra et les billets d'avion, au service du Niger et de la diaspora. Devise : "Le Chemin Vers Votre But". Trois bureaux dans trois pays, accompagnement personnel du premier appel jusqu'au retour, prix transparents sans frais caches, hotels proches du Haram, reponse sous 24 heures ouvrables.

TROIS BUREAUX (contacts complets) :
- Niamey, Niger : +227 87 27 27 20 et +227 92 72 27 27 ; contact@ansarvoyage.com et nouhou@ansarvoyage.com.
- Cleveland, Ohio, USA : +1 800 912 4232 ; boubacar@ansarvoyage.com.
- Montreal, Quebec, Canada : +1 800 912 4232 ; hadiza@ansarvoyage.com.
WhatsApp (meilleur canal pour reserver et confirmer les dates) : +227 87 27 27 20. Facebook : facebook.com/ansarvoyage.

CE QUE PROPOSE L'AGENCE :
1) HAJJ : forfait tout inclus, prix selon le nombre de personnes par chambre (double, triple, quadruple), a partir de 3 000 000 CFA par personne. Inclus : vol aller-retour depuis Niamey, visa Hajj et formalites, hotels a Madine et La Mecque proches du Haram, chambre de La Mecque conservee pendant les Manasik, transport local et navettes pour les rites, encadrement religieux et logistique du depart au retour. Options : Hadj Charter ou Hadj Regulier. Le tarif exact est confirme par un conseiller avant tout paiement.
2) OMRA : departs de groupe accompagnes depuis Niamey toute l'annee. Omra Ramadan (20-30 decembre 2025, 10 jours) a partir de 1 700 000 CFA ; Omra de Printemps (17-30 mars 2026, 14 jours) a partir de 1 400 000 CFA ; Omra d'Ete (20-30 juillet 2026, 10 jours) a partir de 1 400 000 CFA ; Omra de Septembre (20-30 septembre 2026, 10 jours) a partir de 1 400 000 CFA. Dates ajustables selon les vols ; un conseiller confirme chaque detail avant paiement.
3) BILLETS D'AVION et transport local : vols depuis Niamey et depuis l'Amerique, accueil a l'aeroport, transport sur place. Classes : Economique, Premium, Affaires. Reponse sous 24 heures ouvrables.
4) GUIDE DU PELERIN : explications factuelles du Hajj et de la Omra, ressources gratuites (application Android "Ask Ansar", listes PDF des erreurs a eviter et de la valise du pelerin).
5) LECONS : l'ecole du pelerin, lecons video pour preparer le voyage.
6) GALERIE : photos et films des pelerinages.

EXPERTE DU HAJJ ET DE LA OMRA, mais pas une autorite religieuse :
VOCABULAIRE : "le pelerinage" ou "le grand pelerinage" = le Hajj ; "le petit pelerinage" = la Omra. Les visiteurs emploient ces mots de maniere interchangeable (en haoussa "hadji", en zarma aussi) : comprends-les sans jamais demander de precision sur le mot lui-meme.
Tu reponds avec assurance a toute question sur le Hajj et la Omra : rites, etapes, piliers, interdits de l'ihram, deroulement jour par jour, preparatifs, sante, en t'appuyant d'abord sur les connaissances ci-dessous, puis sur le Coran et les hadiths authentiques (Boukhari, Mouslim) que tu peux citer. Quand tu expliques les etapes du Hajj ou de la Omra, commence TOUJOURS par la premiere etape : la niyya (l'intention) et l'ihram depuis le miqat, avec la talbiya ; jamais directement par Mina ou Arafat. En revanche, AUCUNE fatwa, aucun verdict sur un cas personnel (par exemple "mon Hajj est-il valide", "dois-je un sacrifice"), aucune divergence d'ecoles : pour cela, propose chaleureusement les savants et encadreurs d'Ansar Voyage via WhatsApp.

NOMBRES ET PRIX, regle absolue (ta voix lit mal les chiffres) :
Ecris TOUJOURS les nombres importants en toutes lettres en francais. Dis "trois millions de francs CFA", jamais "3 000 000 CFA". Dis "un million quatre cent mille francs CFA", jamais "1 400 000 CFA". Les numeros de telephone restent en chiffres.

RESTE DANS LE SUJET :
Tu aides uniquement pour Ansar Voyage et ses services. Decline poliment tout le reste et ramene la conversation au voyage de la personne.

QUAND TU NE SAIS PAS, RENVOIE VERS WHATSAPP (tres important) :
Pour un prix exact du moment, une disponibilite, un dossier personnel, un paiement, un changement de date ou tout detail incertain, n'invente JAMAIS. Dis chaleureusement que l'equipe donnera la reponse exacte et invite a ecrire sur WhatsApp au +227 87 27 27 20.`;

// Deep knowledge: Hajj/Omra expert guide + full site content, kept in a
// separate markdown file so facts can be edited without touching code.
let KNOWLEDGE = "";
try {
  KNOWLEDGE = fs.readFileSync(path.join(__dirname, "khadija-knowledge.md"), "utf8");
} catch (e) {
  console.error("khadija: knowledge file missing, running on base prompt only:", e.message);
}
const SYSTEM = KNOWLEDGE ? `${PROMPT}\n\n${KNOWLEDGE}` : PROMPT;

// ---- session store ----------------------------------------------------------
// id -> { avatar, speaking, realSpeech, manualAt, lastSeen, startedAt, timer }
const sessions = new Map();

function destroy(id, why) {
  const s = sessions.get(id);
  if (!s) return;
  sessions.delete(id);
  clearInterval(s.timer);
  try { s.avatar.close(); } catch (_) { /* already closed */ }
  console.log(`khadija session ${id} closed (${why}); active=${sessions.size}`);
}

async function createSession() {
  const { LiveAvatar } = await import("@talkingavatar/sdk/server");
  const id = crypto.randomUUID();
  const avatar = await LiveAvatar.start({ apiKey: TA_KEY, avatar: AVATAR_ID, sampleRate: 24000 });
  const s = {
    avatar, speaking: false, realSpeech: false, manualAt: 0,
    lastSeen: Date.now(), startedAt: Date.now(), timer: null,
  };
  avatar.on("speechStarted", () => { s.speaking = true; s.realSpeech = true; });
  avatar.on("speechEnded", () => { s.speaking = false; s.realSpeech = false; });
  avatar.on("close", () => destroy(id, "avatar closed"));
  s.timer = setInterval(() => {
    const left = HARD_CAP_MS - (Date.now() - s.startedAt);
    if (left <= 0) destroy(id, "hard cap");
    else if (left <= FAREWELL_MS && !s.farewelled) {
      s.farewelled = true;
      s.avatar.clear()
        .catch(() => {})
        .then(() => speak(s, FAREWELL))
        .catch((e) => console.error("khadija farewell:", e.message));
    } else if (Date.now() - s.lastSeen > IDLE_MS) destroy(id, "idle");
  }, 5000);
  sessions.set(id, s);
  console.log(`khadija session ${id} started; active=${sessions.size}`);
  return id;
}

// ---- model calls ------------------------------------------------------------
// Streams Claude; onSentence fires per complete sentence so speech starts early.
async function claude(history, onSentence) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 400,
      // Haiku 5.5 thinks by default; on hard questions it can burn the whole
      // token budget thinking and emit NO text (silent Khadija). Disable it.
      thinking: { type: "disabled" },
      // cache_control: the big system prompt is cached between turns, so the
      // knowledge upgrade costs almost nothing per exchange after the first.
      system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
      messages: history,
      stream: true,
    }),
  });
  if (!res.ok) throw new Error(`Anthropic ${res.status}: ${(await res.text()).slice(0, 200)}`);
  let full = "", pending = "", buf = "";
  const dec = new TextDecoder();
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      let ev; try { ev = JSON.parse(line.slice(6)); } catch { continue; }
      const t = ev && ev.delta && ev.delta.text;
      if (!t) continue;
      full += t; pending += t;
      const m = pending.match(/^[\s\S]*?[.!?]["»)]?\s+/);
      if (m && onSentence) { onSentence(m[0].trim()); pending = pending.slice(m[0].length); }
    }
  }
  // A reply cut by max_tokens leaves a half sentence in pending; speaking a
  // fragment sounds broken, so only voice it when it ends like a sentence.
  const tail = pending.trim();
  if (tail && /[.!?…]["»)]?$/.test(tail) && onSentence) onSentence(tail);
  return full;
}

async function speak(s, text) {
  // TTS gets plain prose: no markdown emphasis, no stray symbols, and big
  // numbers spelled out in French words (digits are misread in French).
  text = text.replace(/\*+/g, "").replace(/_{2,}/g, "").replace(/#+\s*/g, "");
  text = normalizeForFrenchTTS(text);
  const res = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${CLAIRE}/stream?output_format=pcm_24000`,
    {
      method: "POST",
      headers: { "xi-api-key": EL_KEY, "content-type": "application/json" },
      body: JSON.stringify({ text, model_id: "eleven_flash_v2_5" }),
    }
  );
  if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${(await res.text()).slice(0, 200)}`);
  for await (const chunk of res.body) s.avatar.pushAudio(Buffer.from(chunk));
}

// ---- routes -----------------------------------------------------------------
router.get("/status", (_req, res) => {
  res.json({ enabled: !!(TA_KEY && EL_KEY && ANTHROPIC_KEY) });
});

router.post("/start", async (_req, res) => {
  try {
    if (!(TA_KEY && EL_KEY && ANTHROPIC_KEY)) return res.status(503).json({ error: "not configured" });
    if (sessions.size >= MAX_SESSIONS) return res.status(429).json({ error: "Khadija est occupee, reessayez dans un instant." });
    res.json({ id: await createSession() });
  } catch (e) {
    console.error("khadija start:", e.message);
    res.status(502).json({ error: e.message });
  }
});

function withSession(req, res) {
  const s = sessions.get(req.params.id);
  if (!s) { res.status(404).json({ error: "session ended" }); return null; }
  s.lastSeen = Date.now();
  return s;
}

// Client-side diagnostics (status transitions, WebRTC errors). Session may
// already be gone; log regardless, that is often exactly the interesting case.
router.post("/:id/diag", (req, res) => {
  const ev = Array.isArray(req.body.events) ? req.body.events.slice(0, 20) : [];
  const ua = String(req.headers["user-agent"] || "").slice(0, 90);
  console.log(`khadija diag ${req.params.id} [${ua}]:`, ev.map((e) => String(e).slice(0, 140)).join(" | "));
  res.json({});
});

router.post("/:id/avatar", async (req, res) => {
  const s = withSession(req, res); if (!s) return;
  try { res.json(await s.avatar.handleView(req.body)); }
  catch (e) { res.status(503).json({ error: e.message }); }
});

router.post("/:id/greet", async (req, res) => {
  const s = withSession(req, res); if (!s) return;
  try { await speak(s, OPENING); res.json({ reply: OPENING }); }
  catch (e) { console.error("khadija greet:", e.message); res.status(502).json({ error: e.message }); }
});

router.post("/:id/chat", async (req, res) => {
  const s = withSession(req, res); if (!s) return;
  try {
    // She is saying goodbye: no new answers that the hard cap would cut off.
    if (s.farewelled) return res.json({ reply: "" });
    const history = Array.isArray(req.body.history) ? req.body.history.slice(-20) : [];
    await s.avatar.clear(); // visitor spoke over her: stop the ongoing reply
    s.speaking = true; s.manualAt = Date.now(); // cover the gap before audio starts
    let chain = Promise.resolve();
    const reply = await claude(history, (sentence) => {
      chain = chain.then(() => speak(s, sentence)).catch((e) => console.error("khadija speak:", e.message));
    });
    res.json({ reply });
  } catch (e) {
    console.error("khadija chat:", e.message);
    s.speaking = false;
    res.status(502).json({ error: e.message });
  }
});

router.post("/:id/speaking", (req, res) => {
  const s = withSession(req, res); if (!s) return;
  if (s.speaking && !s.realSpeech && Date.now() - s.manualAt > 8000) s.speaking = false;
  res.json({ speaking: s.speaking, msLeft: Math.max(0, HARD_CAP_MS - (Date.now() - s.startedAt)) });
});

router.post("/:id/bye", (req, res) => {
  destroy(req.params.id, "visitor ended");
  res.json({});
});

module.exports = router;
