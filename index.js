const express = require('express');
const QRCode = require('qrcode');
const pino = require('pino');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, downloadMediaMessage } = require('@whiskeysockets/baileys');

const app = express();
let qrImage = '';
let status = 'starting';
let sock;
let myJid = '';
const reminders = [];
const notes = [];

app.get('/', (req, res) => {
  if (status === 'connected') return res.send('<h2>Assistant Connected ✅</h2><p>Message yourself on WhatsApp: hi</p>');
  if (qrImage) return res.send(`<h2>Scan with WhatsApp</h2><p>WhatsApp > Settings > Linked Devices > Link a Device</p><img src="${qrImage}" style="width:300px">`);
  res.send('<h2>Starting... refresh in 10 seconds</h2>');
});
app.listen(process.env.PORT || 3000, () => console.log('Web server on'));

async function askGemini(prompt) {
  const key = process.env.GEMINI_API_KEY;
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${key}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
  });
  const j = await r.json();
  return j.candidates?.[0]?.content?.parts?.[0]?.text || 'AI error. Check Gemini key in Render.';
}

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState('auth');
  sock = makeWASocket({ auth: state, logger: pino({ level: 'silent' }), printQRInTerminal: false });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async (u) => {
    if (u.qr) { qrImage = await QRCode.toDataURL(u.qr); status = 'qr'; }
    if (u.connection === 'open') { status = 'connected'; qrImage = ''; myJid = sock.user.id.split(':')[0] + '@s.whatsapp.net'; console.log('Connected', myJid); }
    if (u.connection === 'close') { status = 'closed'; if (u.lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut) start(); }
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    const m = messages[0];
    if (!m.message) return;
    const from = m.key.remoteJid;
    const text = m.message.conversation || m.message.extendedTextMessage?.text || m.message.imageMessage?.caption || '';
    if (text.startsWith('🤖')) return;

    // B: Someone else messages you -> draft to yourself
    if (!m.key.fromMe && from.endsWith('@s.whatsapp.net') && text) {
      const draft = await askGemini(`Write a short friendly WhatsApp reply in same language as this message. Message: "${text}". Only give the reply text.`);
      await sock.sendMessage(myJid, { text: `🤖 📩 Draft reply:\n"${draft}"\n\nOriginal: ${text}` });
      return;
    }

    // A+C: You message yourself
    if (m.key.fromMe && from === myJid) {
      if (m.message.audioMessage) {
        await sock.sendMessage(myJid, { text: '🤖 Voice note received. Transcription coming in upgrade. For now type your idea and I will save it.' });
        return;
      }
      if (!text) return;
      if (text.toLowerCase() === 'hi') return sock.sendMessage(myJid, { text: '🤖 Hi! I am alive 24/7.\nTry:\n/today\n/note buy tripod\n/idea mersing jetty reel\nOr just chat with me.' });
      if (text.startsWith('/note ')) { notes.push(text.slice(6)); return sock.sendMessage(myJid, { text: '🤖 ✅ Note saved' }); }
      if (text.startsWith('/remind ')) { reminders.push(text.slice(8)); return sock.sendMessage(myJid, { text: '🤖 ✅ Reminder saved: ' + text.slice(8) }); }
      if (text === '/today') return sock.sendMessage(myJid, { text: `🤖 ☀️ Today\nReminders: ${reminders.join(', ') || 'none'}\nNotes: ${notes.join(', ') || 'none'}` });
      if (text.startsWith('/idea ') || text.startsWith('/caption')) {
        const out = await askGemini(`You help a personal blog creator in Mersing, Malaysia. Create 3 hooks and 1 caption with hashtags for: ${text}`);
        return sock.sendMessage(myJid, { text: '🤖 ' + out });
      }
      const out = await askGemini(`You are a helpful personal assistant on WhatsApp. Reply short and friendly. User: ${text}`);
      await sock.sendMessage(myJid, { text: '🤖 ' + out });
    }
  });
}
start();
