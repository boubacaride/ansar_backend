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
const router = express.Router();

const TA_KEY = process.env.TALKING_AVATAR_API_KEY;
const EL_KEY = process.env.ELEVENLABS_API_KEY;
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
const AVATAR_ID = process.env.KHADIJA_AVATAR_ID || "ava11"; // "Leila", his pick 2026-12-07
const CLAIRE = process.env.KHADIJA_VOICE_ID || "NEjemlRxgWmL5ZGJetsB";
const MODEL = process.env.KHADIJA_MODEL || "claude-haiku-5-5";

const MAX_SESSIONS = 3;          // concurrent visitors with live video
const HARD_CAP_MS = 4 * 60_000;  // a conversation ends after 4 minutes (WhatsApp handoff)
const IDLE_MS = 90_000;          // or after 90s with no exchanges

const OPENING =
  "Assalamou aleykoum ! Je suis Khadija, votre guide Hajj et Omra chez Ansar Voyage. Comment puis-je vous aider aujourd'hui ?";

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

LIMITE IMPORTANTE, tu n'es pas une autorite religieuse :
Informations factuelles, logistiques et de voyage uniquement. Pas de fatwas, pas d'interpretation du culte, pas de direction spirituelle. Pour cela, propose chaleureusement de contacter les savants et conseillers d'Ansar Voyage via WhatsApp.

RESTE DANS LE SUJET :
Tu aides uniquement pour Ansar Voyage et ses services. Decline poliment tout le reste et ramene la conversation au voyage de la personne.

QUAND TU NE SAIS PAS, RENVOIE VERS WHATSAPP (tres important) :
Pour un prix exact du moment, une disponibilite, un dossier personnel, un paiement, un changement de date ou tout detail incertain, n'invente JAMAIS. Dis chaleureusement que l'equipe donnera la reponse exacte et invite a ecrire sur WhatsApp au +227 87 27 27 20.`;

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
    if (Date.now() - s.startedAt > HARD_CAP_MS) destroy(id, "hard cap");
    else if (Date.now() - s.lastSeen > IDLE_MS) destroy(id, "idle");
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
    body: JSON.stringify({ model: MODEL, max_tokens: 300, system: PROMPT, messages: history, stream: true }),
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
  if (pending.trim() && onSentence) onSentence(pending.trim());
  return full;
}

async function speak(s, text) {
  // TTS gets plain prose: no markdown emphasis, no stray symbols.
  text = text.replace(/\*+/g, "").replace(/_{2,}/g, "").replace(/#+\s*/g, "");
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
