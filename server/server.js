'use strict';
/*
 * AI Agent Workspace — Server
 * Node.js >= 18, zero external dependencies (built-in http + fetch).
 *
 * يربط تطبيق «الوكيل الذكي» بجميع مزودي الذكاء الاصطناعي.
 * مفاتيح المزودين تُقرأ من متغيرات البيئة فقط، ولا توجد أي مفاتيح في الكود.
 */
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';
const SERVER_API_KEY = (process.env.SERVER_API_KEY || '').trim();
// بريد المشرفين المسموح لهم بدخول الإدارة بحساب التطبيق (فواصل).
// إن غاب المتغير أو فرغ فالافتراضي بريد مالك التطبيق.
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || '').split(',')
  .map(e => e.trim().toLowerCase()).filter(Boolean);
if (!ADMIN_EMAILS.length) ADMIN_EMAILS.push('baligh212@gmail.com');
const MAX_BODY_BYTES = parseInt(process.env.MAX_BODY_BYTES || '1048576', 10); // 1MB
const CHAT_MAX_BYTES = parseInt(process.env.CHAT_MAX_BYTES || '8388608', 10); // 8MB (صور مرفقة)
const PROVIDER_TIMEOUT_MS = parseInt(process.env.PROVIDER_TIMEOUT_MS || '120000', 10);
const RATE_LIMIT_PER_MINUTE = parseInt(process.env.RATE_LIMIT_PER_MINUTE || '60', 10);
const AUTH_RATE_LIMIT_PER_MINUTE = parseInt(process.env.AUTH_RATE_LIMIT_PER_MINUTE || '15', 10);
const SYNC_MAX_BYTES = parseInt(process.env.SYNC_MAX_BYTES || '5242880', 10); // 5MB
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'db.json');
// إن ضُبط DATABASE_URL (Neon Postgres) حُفظت الحسابات والمزامنة فيه بدل ملف JSON،
// وهو المناسب للنشر المجاني ذي القرص المؤقت (مثل Koyeb + Neon).
const DATABASE_URL = (process.env.DATABASE_URL || '').trim();
const DB_TIMEOUT_MS = parseInt(process.env.DB_TIMEOUT_MS || '15000', 10);
let AUTH_SECRET = (process.env.AUTH_SECRET || '').trim();
if (!AUTH_SECRET) {
  AUTH_SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('[تحذير] AUTH_SECRET غير مضبوط: وُلّد سر عشوائي لهذا التشغيل، وستنتهي جلسات المستخدمين عند إعادة تشغيل السيرفر. اضبط AUTH_SECRET في متغيرات البيئة للنشر الدائم.');
}

/* ------------------------------------------------------------------ */
/* المزودون                                                            */
/* ------------------------------------------------------------------ */
// type: 'gemini' | 'anthropic' | 'openai' (OpenAI-compatible)
const PROVIDERS = [
  {
    id: 'gemini', name: 'Google Gemini', type: 'gemini',
    keyEnv: 'GEMINI_API_KEY',
    baseUrl: process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta',
    model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite'
  },
  {
    id: 'openai', name: 'OpenAI', type: 'openai',
    keyEnv: 'OPENAI_API_KEY',
    baseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
    model: process.env.OPENAI_MODEL || 'gpt-4o-mini'
  },
  {
    id: 'anthropic', name: 'Anthropic Claude', type: 'anthropic',
    keyEnv: 'ANTHROPIC_API_KEY',
    baseUrl: process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com/v1',
    model: process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-latest'
  },
  {
    id: 'deepseek', name: 'DeepSeek', type: 'openai',
    keyEnv: 'DEEPSEEK_API_KEY',
    baseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
    model: process.env.DEEPSEEK_MODEL || 'deepseek-chat'
  },
  {
    id: 'groq', name: 'Groq', type: 'openai',
    keyEnv: 'GROQ_API_KEY',
    baseUrl: process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1',
    model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile'
  },
  {
    id: 'openrouter', name: 'OpenRouter', type: 'openai',
    keyEnv: 'OPENROUTER_API_KEY',
    baseUrl: process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1',
    model: process.env.OPENROUTER_MODEL || 'openai/gpt-4o-mini'
  },
  {
    id: 'xai', name: 'xAI Grok', type: 'openai',
    keyEnv: 'XAI_API_KEY',
    baseUrl: process.env.XAI_BASE_URL || 'https://api.x.ai/v1',
    model: process.env.XAI_MODEL || 'grok-3-mini'
  },
  {
    id: 'mistral', name: 'Mistral', type: 'openai',
    keyEnv: 'MISTRAL_API_KEY',
    baseUrl: process.env.MISTRAL_BASE_URL || 'https://api.mistral.ai/v1',
    model: process.env.MISTRAL_MODEL || 'mistral-small-latest'
  },
  {
    id: 'together', name: 'Together AI', type: 'openai',
    keyEnv: 'TOGETHER_API_KEY',
    baseUrl: process.env.TOGETHER_BASE_URL || 'https://api.together.xyz/v1',
    model: process.env.TOGETHER_MODEL || 'meta-llama/Llama-3.3-70B-Instruct-Turbo'
  },
  {
    // Ollama محلي دون مفتاح؛ يُعدّ مهيأً فقط عند ضبط OLLAMA_BASE_URL صراحة.
    id: 'ollama', name: 'Ollama (محلي)', type: 'openai',
    keyEnv: null,
    baseUrl: process.env.OLLAMA_BASE_URL || 'http://localhost:11434/v1',
    model: process.env.OLLAMA_MODEL || 'llama3.1',
    configured: () => Boolean((process.env.OLLAMA_BASE_URL || '').trim())
  }
];

function providerKey(p) {
  return p.keyEnv ? (process.env[p.keyEnv] || '').trim() : '';
}
function isConfigured(p) {
  if (typeof p.configured === 'function') return p.configured();
  return Boolean(providerKey(p));
}
function findProvider(id) {
  if (!id) return null;
  const wanted = String(id).toLowerCase();
  return PROVIDERS.find(p => p.id === wanted) || null;
}
function firstConfiguredProvider() {
  return PROVIDERS.find(isConfigured) || null;
}

/* ------------------------------------------------------------------ */
/* الوكلاء الافتراضيون (نفس وكلاء التطبيق)                             */
/* ------------------------------------------------------------------ */
const AGENTS = [
  {
    id: 'planner', name: 'وكيل التخطيط الاستراتيجي', icon: '🧠',
    prompt: 'أنت وكيل تخطيط استراتيجي خبير. قم بتفكيك الأهداف المعقدة إلى خطط عملية ومراحل قابلة للتنفيذ بوضوح باللغة العربية.'
  },
  {
    id: 'researcher', name: 'وكيل البحث الحي', icon: '🌐',
    prompt: 'أنت وكيل بحث وتحقق معلوماتي. قدم إجابات دقيقة ومحدثة ومنظمة باللغة العربية، وميّز بين المؤكد والمحتمل.'
  },
  {
    id: 'engineer', name: 'وكيل هندسة البرمجيات', icon: '💻',
    prompt: 'أنت مهندس برمجيات خبير. اكتب شيفرات برمجية نظيفة وقابلة للتشغيل مع شرح معماري واضح باللغة العربية.'
  },
  {
    id: 'content', name: 'وكيل صناعة المحتوى', icon: '✍️',
    prompt: 'أنت خبير صياغة محتوى إبداعي وتسويقي باللغة العربية الفصحى المعاصرة والجذابة.'
  }
];
// أسماء بديلة مستخدمة داخل التطبيق
const AGENT_ALIASES = { coder: 'engineer', writer: 'content' };

function findAgent(id) {
  if (!id) return null;
  const wanted = AGENT_ALIASES[String(id)] || String(id);
  return AGENTS.find(a => a.id === wanted) || null;
}

// يقبل عنصر وكيل: معرّف نصي أو كائن {id,name,icon,prompt} (للوكلاء المخصصين من التطبيق)
function resolveAgent(item) {
  if (typeof item === 'string') return findAgent(item);
  if (item && typeof item === 'object') {
    const known = findAgent(item.id);
    const prompt = String(item.prompt || item.system || (known && known.prompt) || '').trim();
    if (!prompt) return null;
    return {
      id: String(item.id || (known && known.id) || 'custom'),
      name: String(item.name || (known && known.name) || 'وكيل مخصص'),
      icon: String(item.icon || (known && known.icon) || '🤖'),
      prompt
    };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* أدوات HTTP                                                          */
/* ------------------------------------------------------------------ */
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Server-Key',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS'
  });
  res.end(body);
}
function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function readBody(req, maxBytes) {
  const limit = maxBytes || MAX_BODY_BYTES;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('حجم الطلب أكبر من الحد المسموح'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('جسم الطلب ليس JSON صالحاً'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

// حد معدل بسيط لكل IP (نافذة دقيقة واحدة)
const rateBuckets = new Map();
function rateLimited(ip) {
  if (!RATE_LIMIT_PER_MINUTE || RATE_LIMIT_PER_MINUTE <= 0) return false;
  const now = Date.now();
  const windowStart = now - 60000;
  const hits = (rateBuckets.get(ip) || []).filter(t => t > windowStart);
  hits.push(now);
  rateBuckets.set(ip, hits);
  if (rateBuckets.size > 10000) rateBuckets.clear();
  return hits.length > RATE_LIMIT_PER_MINUTE;
}

function timingSafeStrEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (!ba.length || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

// حماية نقاط المزودين بمفتاح السيرفر: يُرسل في X-Server-Key،
// ويُقبل أيضاً في Authorization: Bearer للتوافق الخلفي.
function authorized(req) {
  if (!SERVER_API_KEY) return true;
  if (timingSafeStrEqual(req.headers['x-server-key'], SERVER_API_KEY)) return true;
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  return timingSafeStrEqual(token, SERVER_API_KEY);
}

function bearerToken(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

function isAdmin(user) {
  return Boolean(user) && ADMIN_EMAILS.includes(String(user.email || '').toLowerCase());
}

// صلاحية الإدارة (/admin/stats و/providers من صفحة الإدارة): إما مفتاح
// السيرفر الصحيح، أو Bearer token حساب تطبيق صالح بريده ضمن ADMIN_EMAILS.
// يعيد { ok:true, user? } أو { ok:false, status, error }:
// دون بيانات دخول أو بتوكن غير صالح 401، وحساب صالح غير مشرف 403،
// وقاعدة Neon غير متاحة عند التحقق من التوكن 503.
async function checkAdminAccess(req) {
  if (SERVER_API_KEY && authorized(req)) return { ok: true };
  const token = bearerToken(req);
  if (!token) {
    return { ok: false, status: 401, error: 'غير مصرّح: سجّل الدخول بحساب مشرف أو أدخل مفتاح سيرفر صحيحاً' };
  }
  if (!(await ensureDbReady())) {
    return { ok: false, status: 503, error: 'قاعدة البيانات السحابية غير متاحة حالياً، حاول مجدداً بعد قليل' };
  }
  const user = verifyToken(token);
  if (!user) {
    return { ok: false, status: 401, error: 'جلسة غير صالحة أو منتهية، سجّل الدخول مجدداً' };
  }
  if (!isAdmin(user)) {
    return { ok: false, status: 403, error: 'هذا الحساب ليس مشرفاً، فلا يمكنه فتح الإدارة' };
  }
  return { ok: true, user };
}

// حد معدل أشد لمحاولات إنشاء الحساب وتسجيل الدخول لكل IP
const authRateBuckets = new Map();
function authRateLimited(ip) {
  if (!AUTH_RATE_LIMIT_PER_MINUTE || AUTH_RATE_LIMIT_PER_MINUTE <= 0) return false;
  const now = Date.now();
  const hits = (authRateBuckets.get(ip) || []).filter(t => t > now - 60000);
  hits.push(now);
  authRateBuckets.set(ip, hits);
  if (authRateBuckets.size > 10000) authRateBuckets.clear();
  return hits.length > AUTH_RATE_LIMIT_PER_MINUTE;
}

/* ------------------------------------------------------------------ */
/* الحسابات والتخزين السحابي                                           */
/* وضعان: ملف JSON واحد بكتابة ذرية (محلي)، أو Neon Postgres عبر       */
/* DATABASE_URL وHTTP SQL API بـfetch فقط (نشر مجاني بقرص مؤقت).       */
/* في الحالتين بنية البيانات واحدة: { users: [...] } وكل مستخدم فيه    */
/* sync لبيانات مزامنته.                                               */
/* ------------------------------------------------------------------ */
let db = { users: [] };
let dbReady = !DATABASE_URL;
let dbInitPromise = null;
let saveQueue = Promise.resolve();

// إخفاء سلسلة الاتصال وكلمة مرورها من أي رسالة خطأ أو سجل
function sanitizeDbError(err) {
  let out = String((err && err.message) || err || 'خطأ غير معروف');
  if (DATABASE_URL) {
    out = out.split(DATABASE_URL).join('***');
    try {
      const u = new URL(DATABASE_URL);
      if (u.password) out = out.split(decodeURIComponent(u.password)).join('***');
      if (u.username) out = out.split(decodeURIComponent(u.username)).join('***');
    } catch { /* سلسلة غير صالحة أصلاً */ }
  }
  return out.slice(0, 300);
}

// نقطة Neon HTTP SQL: https://<host>/sql — المضيف من سلسلة الاتصال
// مع إزالة لاحقة -pooler، وhttp فقط للمضيف المحلي (تطوير/اختبار).
function neonSqlEndpoint() {
  const u = new URL(DATABASE_URL);
  const host = u.hostname.replace(/-pooler(?=\.)/, '');
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  const port = isLocal && u.port ? ':' + u.port : '';
  return (isLocal ? 'http' : 'https') + '://' + host + port + '/sql';
}

async function neonQuery(query, params) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DB_TIMEOUT_MS);
  let resp;
  try {
    resp = await fetch(neonSqlEndpoint(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Neon-Connection-String': DATABASE_URL
      },
      body: JSON.stringify({ query, params: params || [] }),
      signal: controller.signal
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('انتهت مهلة الاتصال بقاعدة بيانات Neon');
    throw new Error('تعذر الاتصال بقاعدة بيانات Neon: ' + sanitizeDbError(err));
  } finally {
    clearTimeout(timer);
  }
  const raw = await resp.text();
  let data = null;
  try { data = JSON.parse(raw); } catch { /* نص غير JSON */ }
  if (!resp.ok) {
    const msg = (data && (data.message || data.error)) || ('HTTP ' + resp.status);
    throw new Error('خطأ من قاعدة بيانات Neon: ' + sanitizeDbError(new Error(String(msg))));
  }
  return data || {};
}

async function initNeonDb() {
  await neonQuery(
    'CREATE TABLE IF NOT EXISTS app_state (' +
    'id text PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())'
  );
  const result = await neonQuery('SELECT data FROM app_state WHERE id = $1', ['main']);
  const rows = Array.isArray(result.rows) ? result.rows : [];
  if (rows.length && rows[0] && rows[0].data !== undefined && rows[0].data !== null) {
    const parsed = typeof rows[0].data === 'string' ? JSON.parse(rows[0].data) : rows[0].data;
    if (parsed && Array.isArray(parsed.users)) db = parsed;
  } else {
    await neonQuery(
      'INSERT INTO app_state (id, data, updated_at) VALUES ($1, $2::jsonb, now()) ' +
      'ON CONFLICT (id) DO NOTHING',
      ['main', JSON.stringify(db)]
    );
  }
}

// يضمن تحميل قاعدة Neon قبل خدمة الحسابات/المزامنة، مع إعادة محاولة
// عند كل طلب إن فشل الاتصال الأولي (حتى لا تُكتب بيانات فارغة فوق السحابية).
function ensureDbReady() {
  if (dbReady) return Promise.resolve(true);
  if (!dbInitPromise) {
    dbInitPromise = initNeonDb()
      .then(() => {
        dbReady = true;
        console.log('Accounts/sync storage: Neon Postgres (DATABASE_URL) | registered users:', db.users.length);
        return true;
      })
      .catch(err => {
        console.error('[خطأ] فشل الاتصال بقاعدة بيانات Neon، ستُرفض طلبات الحسابات والمزامنة مؤقتاً حتى ينجح الاتصال:', sanitizeDbError(err));
        return false;
      })
      .finally(() => { dbInitPromise = null; });
  }
  return dbInitPromise;
}

function loadDbFile() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.users)) db = parsed;
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn('[تحذير] تعذر قراءة ملف البيانات، سيبدأ السيرفر بقاعدة فارغة:', err.message);
  }
}

// حفظ متسلسل: كل حفظ ينتظر سابقه حتى لا تتداخل الكتابات أو تتجاوز بعضها.
// يعيد Promise يرفض عند فشل الحفظ حتى يبلّغ المعالج المستخدم بدل ادعاء النجاح.
function saveDb() {
  const snapshot = JSON.stringify(db, null, 2);
  const task = saveQueue.then(async () => {
    if (DATABASE_URL) {
      await neonQuery(
        'INSERT INTO app_state (id, data, updated_at) VALUES ($1, $2::jsonb, now()) ' +
        'ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()',
        ['main', snapshot]
      );
    } else {
      fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
      const tmp = DATA_FILE + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, snapshot, 'utf8');
      fs.renameSync(tmp, DATA_FILE);
    }
  });
  // السلسلة تستمر حتى لو فشل حفظ، والفشل يصل لصاحب هذا الحفظ فقط
  saveQueue = task.catch(err => {
    console.error('[خطأ] فشل حفظ بيانات الحسابات والمزامنة:', sanitizeDbError(err));
  });
  return task;
}

if (DATABASE_URL) {
  ensureDbReady();
} else {
  loadDbFile();
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}
function publicUser(u) {
  return { id: u.id, name: u.name, email: u.email, createdAt: u.createdAt };
}
function findUserByEmail(email) {
  return db.users.find(u => u.email === email) || null;
}

function base64url(buf) {
  return Buffer.from(buf).toString('base64url');
}
function signToken(user) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64url(JSON.stringify({
    sub: user.id, email: user.email, name: user.name,
    iat: now, exp: now + 30 * 24 * 60 * 60
  }));
  const sig = crypto.createHmac('sha256', AUTH_SECRET)
    .update(header + '.' + payload).digest('base64url');
  return header + '.' + payload + '.' + sig;
}
function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const expected = crypto.createHmac('sha256', AUTH_SECRET)
    .update(parts[0] + '.' + parts[1]).digest('base64url');
  if (!timingSafeStrEqual(parts[2], expected)) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); }
  catch { return null; }
  if (!payload.sub || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
  return db.users.find(u => u.id === payload.sub) || null;
}
function userFromRequest(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  return verifyToken(token);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
async function handleRegister(req, res) {
  const body = await readBody(req);
  const name = String(body.name || '').trim().slice(0, 80);
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!name) return sendError(res, 400, 'يلزم إدخال الاسم');
  if (!EMAIL_RE.test(email)) return sendError(res, 400, 'صيغة البريد الإلكتروني غير صحيحة');
  if (password.length < 8) return sendError(res, 400, 'كلمة المرور يجب أن تكون 8 أحرف على الأقل');
  if (findUserByEmail(email)) return sendError(res, 409, 'يوجد حساب مسجل بهذا البريد الإلكتروني، سجّل الدخول بدلاً من ذلك');
  const salt = crypto.randomBytes(16).toString('hex');
  const user = {
    id: crypto.randomUUID(),
    name, email,
    salt,
    passHash: hashPassword(password, salt),
    createdAt: new Date().toISOString(),
    sync: null
  };
  db.users.push(user);
  try {
    await saveDb();
  } catch {
    db.users = db.users.filter(u => u.id !== user.id);
    return sendError(res, 502, 'تعذر حفظ الحساب في قاعدة البيانات، حاول مجدداً بعد قليل');
  }
  sendJson(res, 201, { token: signToken(user), user: publicUser(user) });
}
async function handleLogin(req, res) {
  const body = await readBody(req);
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const user = findUserByEmail(email);
  // رسالة عامة واحدة حتى لا نكشف وجود الحساب من عدمه
  if (!user || !timingSafeStrEqual(hashPassword(password, user.salt), user.passHash)) {
    return sendError(res, 401, 'البريد الإلكتروني أو كلمة المرور غير صحيحة');
  }
  sendJson(res, 200, { token: signToken(user), user: publicUser(user) });
}

// مفاتيح البيانات المسموح بمزامنتها فقط — لا مفاتيح API ولا توكنات أبداً
const SYNC_KEYS = ['agents', 'messages', 'conversations', 'activeConversationId', 'tasks', 'memory', 'activeAgentId', 'teamMode', 'provider', 'model', 'generation', 'theme', 'fontScale', 'autoTts'];
function sanitizeSyncData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const out = {};
  for (const key of SYNC_KEYS) {
    if (data[key] !== undefined) out[key] = data[key];
  }
  return out;
}
async function handleSyncPut(req, res, user) {
  const body = await readBody(req, SYNC_MAX_BYTES);
  const data = sanitizeSyncData(body.data);
  if (!data) return sendError(res, 400, 'يلزم حقل data: كائن بيانات المزامنة');
  const updatedAt = new Date().toISOString();
  const previousSync = user.sync;
  user.sync = { data, updatedAt };
  try {
    await saveDb();
  } catch {
    user.sync = previousSync;
    return sendError(res, 502, 'تعذر حفظ بيانات المزامنة في قاعدة البيانات، حاول مجدداً بعد قليل');
  }
  sendJson(res, 200, { ok: true, updatedAt });
}

/* ------------------------------------------------------------------ */
/* نداء المزودين                                                       */
/* ------------------------------------------------------------------ */
function sanitize(text, provider) {
  let out = String(text || '');
  const key = provider ? providerKey(provider) : '';
  if (key) out = out.split(key).join('***');
  if (SERVER_API_KEY) out = out.split(SERVER_API_KEY).join('***');
  if (DATABASE_URL) out = out.split(DATABASE_URL).join('***');
  return out.slice(0, 500);
}

async function fetchJson(url, options, provider) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  let resp;
  try {
    resp = await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error(`انتهت مهلة الاتصال بالمزود ${provider.name}`);
    }
    throw new Error(`تعذر الاتصال بالمزود ${provider.name}: ${sanitize(err && err.message, provider)}`);
  } finally {
    clearTimeout(timer);
  }
  const raw = await resp.text();
  let data = null;
  try { data = JSON.parse(raw); } catch { /* نص غير JSON */ }
  if (!resp.ok) {
    const msg =
      (data && data.error && (data.error.message || data.error)) ||
      (data && data.message) ||
      raw ||
      resp.statusText;
    throw new Error(`خطأ من المزود ${provider.name} (${resp.status}): ${sanitize(msg, provider)}`);
  }
  if (!data) throw new Error(`رد غير صالح من المزود ${provider.name}`);
  return data;
}

function joinUrl(base, path) {
  return String(base).replace(/\/+$/, '') + path;
}


/* ------------------------------------------------------------------ */
/* مرفقات الصور وإعدادات التوليد وبحث الويب                             */
/* ------------------------------------------------------------------ */
const VISION_PROVIDERS = ['gemini', 'anthropic', 'openai', 'openrouter', 'xai'];
const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const MAX_ATTACHMENTS = 4;
const MAX_ATTACHMENT_B64 = 2800000; // ~2MB لكل صورة

function normalizeAttachments(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) {
    throw Object.assign(new Error('حقل attachments يجب أن يكون مصفوفة صور'), { status: 400 });
  }
  if (input.length > MAX_ATTACHMENTS) {
    throw Object.assign(new Error(`الحد الأقصى ${MAX_ATTACHMENTS} صور مرفقة في الرسالة الواحدة`), { status: 400 });
  }
  return input.map((a, i) => {
    const mimeType = String((a && (a.mimeType || a.mime_type)) || '').toLowerCase();
    const data = String((a && a.data) || '').replace(/^data:[^;]+;base64,/, '');
    if (!IMAGE_MIMES.includes(mimeType)) {
      throw Object.assign(new Error(`نوع الصورة المرفقة ${i + 1} غير مدعوم (المسموح: PNG وJPEG وWebP وGIF)`), { status: 400 });
    }
    if (!data || !/^[A-Za-z0-9+/=]+$/.test(data)) {
      throw Object.assign(new Error(`بيانات الصورة المرفقة ${i + 1} غير صالحة`), { status: 400 });
    }
    if (data.length > MAX_ATTACHMENT_B64) {
      throw Object.assign(new Error(`الصورة المرفقة ${i + 1} كبيرة جداً (الحد نحو 2MB)`), { status: 413 });
    }
    return { mimeType, data };
  });
}

function normalizeGeneration(input) {
  const g = (input && typeof input === 'object') ? input : {};
  let temperature = Number(g.temperature);
  if (!Number.isFinite(temperature)) temperature = undefined;
  else temperature = Math.min(2, Math.max(0, temperature));
  let maxTokens = parseInt(g.maxTokens, 10);
  if (!Number.isFinite(maxTokens)) maxTokens = undefined;
  else maxTokens = Math.min(8192, Math.max(64, maxTokens));
  return { temperature, maxTokens };
}

function validateCallOptions(provider, options) {
  if (options.attachments && options.attachments.length && !VISION_PROVIDERS.includes(provider.id)) {
    throw Object.assign(
      new Error(`المزود ${provider.name} لا يدعم تحليل الصور المرفقة هنا؛ اختر Gemini أو OpenAI أو Claude أو OpenRouter أو xAI`),
      { status: 400 }
    );
  }
  if (options.webSearch && provider.type !== 'gemini') {
    throw Object.assign(
      new Error('بحث الويب الحي متاح حالياً مع مزود Gemini فقط؛ اختر Gemini أو أوقف مفتاح البحث'),
      { status: 400 }
    );
  }
}

/* ------------------------------------------------------------------ */
/* قراءة رابط مع حماية SSRF                                            */
/* ------------------------------------------------------------------ */
function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
      host.endsWith('.internal') || host.endsWith('.home.arpa')) return true;
  if (host === '::1' || host.startsWith('fe80:') || host.startsWith('fc') && host.includes(':') ||
      host.startsWith('fd') && host.includes(':')) return true;
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 192 && b === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
  }
  // أسماء بلا نقطة (داخلية عادة) مرفوضة
  if (!host.includes('.') && !host.includes(':')) return true;
  return false;
}

function validatePublicUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); }
  catch { throw Object.assign(new Error('الرابط غير صالح'), { status: 400 }); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw Object.assign(new Error('يُسمح بروابط http وhttps فقط'), { status: 400 });
  }
  if (u.username || u.password) {
    throw Object.assign(new Error('الروابط التي تحتوي بيانات دخول غير مسموحة'), { status: 400 });
  }
  if (isPrivateHost(u.hostname)) {
    throw Object.assign(new Error('هذا الرابط يشير إلى عنوان خاص أو محلي، وهو محظور لأسباب أمنية'), { status: 400 });
  }
  return u;
}

function htmlToText(html) {
  const titleMatch = String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const decode = (t) => t
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(Number(n)); } catch { return ''; } });
  let text = String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|section|article|li|h[1-6]|tr|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  text = decode(text).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
  return { title: titleMatch ? decode(titleMatch[1]).replace(/\s+/g, ' ').trim() : '', text };
}

// messages: [{role:'user'|'assistant'|'system', content}] — يعيد {text, sources}
async function callProvider(provider, model, system, messages, options) {
  options = options || {};
  const attachments = options.attachments || [];
  const generation = options.generation || {};
  const key = providerKey(provider);

  if (provider.type === 'gemini') {
    if (['gemini-2.5-flash','gemini-2.5-flash-lite','gemini-2.0-flash','gemini-2.0-flash-lite','gemini-1.5-flash'].includes(model)) model = 'gemini-3.5-flash-lite';
    const contents = messages
      .filter(m => m.role === 'user' || m.role === 'assistant')
      .map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }]
      }));
    if (attachments.length && contents.length) {
      const lastUser = [...contents].reverse().find(cn => cn.role === 'user') || contents[contents.length - 1];
      for (const a of attachments) {
        lastUser.parts.push({ inline_data: { mime_type: a.mimeType, data: a.data } });
      }
    }
    const body = { contents };
    if (system) body.system_instruction = { parts: [{ text: system }] };
    if (options.webSearch) body.tools = [{ google_search: {} }];
    const genCfg = {};
    if (generation.temperature !== undefined) genCfg.temperature = generation.temperature;
    if (generation.maxTokens !== undefined) genCfg.maxOutputTokens = generation.maxTokens;
    if (Object.keys(genCfg).length) body.generationConfig = genCfg;
    const data = await fetchJson(
      joinUrl(provider.baseUrl, `/models/${encodeURIComponent(model)}:generateContent`),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body)
      },
      provider
    );
    const parts = (data.candidates && data.candidates[0] &&
      data.candidates[0].content && data.candidates[0].content.parts) || [];
    const text = parts.map(p => p.text || '').join('\n').trim();
    if (!text) throw new Error(`رد فارغ من المزود ${provider.name}`);
    const chunks = (data.candidates && data.candidates[0] &&
      data.candidates[0].groundingMetadata &&
      data.candidates[0].groundingMetadata.groundingChunks) || [];
    const sources = chunks
      .filter(ch => ch && ch.web && ch.web.uri)
      .map(ch => ({ title: ch.web.title || ch.web.uri, uri: ch.web.uri }));
    return { text, sources };
  }

  if (provider.type === 'anthropic') {
    const msgs = messages
      .filter(m => m.role === 'user' || m.role === 'assistant')
      .map(m => ({ role: m.role, content: m.content }));
    if (attachments.length && msgs.length) {
      const lastUser = [...msgs].reverse().find(m => m.role === 'user') || msgs[msgs.length - 1];
      lastUser.content = [
        ...attachments.map(a => ({
          type: 'image',
          source: { type: 'base64', media_type: a.mimeType, data: a.data }
        })),
        { type: 'text', text: String(lastUser.content) }
      ];
    }
    const body = { model, max_tokens: generation.maxTokens || 4096, messages: msgs };
    if (generation.temperature !== undefined) body.temperature = Math.min(1, generation.temperature);
    if (system) body.system = system;
    const data = await fetchJson(joinUrl(provider.baseUrl, '/messages'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify(body)
    }, provider);
    const text = (data.content || [])
      .filter(b => b && b.type === 'text')
      .map(b => b.text || '')
      .join('\n')
      .trim();
    if (!text) throw new Error(`رد فارغ من المزود ${provider.name}`);
    return { text, sources: [] };
  }

  // OpenAI-compatible (OpenAI, DeepSeek, Groq, OpenRouter, xAI, Mistral, Together, Ollama)
  const msgs = [];
  if (system) msgs.push({ role: 'system', content: system });
  for (const m of messages) msgs.push({ role: m.role, content: m.content });
  if (attachments.length && msgs.length) {
    const lastUser = [...msgs].reverse().find(m => m.role === 'user') || msgs[msgs.length - 1];
    lastUser.content = [
      { type: 'text', text: String(lastUser.content) },
      ...attachments.map(a => ({
        type: 'image_url',
        image_url: { url: `data:${a.mimeType};base64,${a.data}` }
      }))
    ];
  }
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  const data = await fetchJson(joinUrl(provider.baseUrl, '/chat/completions'), {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model, messages: msgs,
      ...(generation.temperature !== undefined ? { temperature: generation.temperature } : {}),
      ...(generation.maxTokens !== undefined ? { max_tokens: generation.maxTokens } : {})
    })
  }, provider);
  const choice = data.choices && data.choices[0];
  let content = choice && choice.message ? choice.message.content : '';
  if (Array.isArray(content)) {
    content = content.map(p => (p && (p.text || p.content)) || '').join('\n');
  }
  const text = String(content || '').trim();
  if (!text) throw new Error(`رد فارغ من المزود ${provider.name}`);
  return { text, sources: [] };
}

function resolveProvider(requestedId) {
  if (requestedId) {
    const p = findProvider(requestedId);
    if (!p) {
      throw Object.assign(
        new Error(`مزود غير معروف: ${requestedId}. المزودون المدعومون: ${PROVIDERS.map(x => x.id).join(', ')}`),
        { status: 400 }
      );
    }
    if (!isConfigured(p)) {
      throw Object.assign(
        new Error(`المزود ${p.name} غير مهيأ على السيرفر: اضبط متغير البيئة ${p.keyEnv || 'OLLAMA_BASE_URL'} ثم أعد تشغيل السيرفر.`),
        { status: 400 }
      );
    }
    return p;
  }
  const p = firstConfiguredProvider();
  if (!p) {
    throw Object.assign(
      new Error('لا يوجد أي مزود ذكاء اصطناعي مهيأ على السيرفر. اضبط مفتاح مزود واحد على الأقل في متغيرات البيئة (مثل GEMINI_API_KEY أو OPENAI_API_KEY) ثم أعد تشغيل السيرفر.'),
      { status: 503 }
    );
  }
  return p;
}

function normalizeMessages(input) {
  if (!Array.isArray(input) || input.length === 0) return null;
  const out = [];
  for (const m of input) {
    if (!m || typeof m.content !== 'string' || !m.content.trim()) continue;
    const role = ['user', 'assistant', 'system'].includes(m.role) ? m.role : 'user';
    out.push({ role, content: m.content });
  }
  return out.length ? out : null;
}

const FORMAT_INSTRUCTION = `
التزم بهيكلة ردك بالصيغة التالية دائماً:
<thought>
اكتب هنا خطة التفكير المنطقية المختصرة وخطوات المعالجة.
</thought>
اكتب هنا الإجابة الكاملة والمنسقة بوضوح للمستخدم.
<tasks>
إذا كان الطلب يتضمن مشروعاً أو خطة قابلة للتجزئة، اكتب هنا حتى 4 مهام فرعية قابلة للتنفيذ كل مهمة في سطر يبدأ بـ "- "، وإلا اتركه فارغاً.
</tasks>`;

/* ------------------------------------------------------------------ */
/* نقاط النهاية                                                        */
/* ------------------------------------------------------------------ */
async function handleChat(req, res) {
  const body = await readBody(req, CHAT_MAX_BYTES);
  const messages = normalizeMessages(body.messages);
  if (!messages) return sendError(res, 400, 'يلزم حقل messages: مصفوفة غير فارغة من {role, content}');

  let agent = null;
  if (body.agentId) {
    agent = findAgent(body.agentId);
    if (!agent) return sendError(res, 400, `وكيل غير معروف: ${body.agentId}`);
  }
  const provider = resolveProvider(body.provider);
  const model = String(body.model || provider.model);

  const systemParts = [];
  if (agent) systemParts.push(agent.prompt);
  if (body.system) systemParts.push(String(body.system));
  if (Array.isArray(body.memory) && body.memory.length) {
    systemParts.push('[ذاكرة العمل النشطة]:\n- ' + body.memory.map(String).join('\n- '));
  }
  if (body.format !== false) systemParts.push(FORMAT_INSTRUCTION);
  const system = systemParts.join('\n\n') || undefined;

  const options = {
    attachments: normalizeAttachments(body.attachments),
    webSearch: body.webSearch === true,
    generation: normalizeGeneration(body.generation)
  };
  validateCallOptions(provider, options);
  const result = await callProvider(provider, model, system, messages, options);
  sendJson(res, 200, {
    provider: provider.id,
    model,
    agentId: agent ? agent.id : null,
    text: result.text,
    sources: result.sources || []
  });
}

async function handleTeam(req, res) {
  const body = await readBody(req);
  const goal = String(body.goal || '').trim();
  if (!goal) return sendError(res, 400, 'يلزم حقل goal: هدف الفريق');

  let team;
  if (Array.isArray(body.agents) && body.agents.length) {
    team = body.agents.map(resolveAgent).filter(Boolean);
    if (!team.length) return sendError(res, 400, 'لم يتم التعرف على أي وكيل في حقل agents');
  } else {
    team = AGENTS.slice();
  }

  const provider = resolveProvider(body.provider);
  const model = String(body.model || provider.model);
  const memoryBlock = Array.isArray(body.memory) && body.memory.length
    ? '\n\n[ذاكرة العمل النشطة]:\n- ' + body.memory.map(String).join('\n- ')
    : '';

  const results = [];
  const outputs = [];
  for (let i = 0; i < team.length; i++) {
    const agent = team[i];
    const previous = outputs.length
      ? '\n\n[مخرجات زملائك في الفريق قبلك]:\n' + outputs
          .map(o => `--- ${o.agent.icon} ${o.agent.name} ---\n${o.content}`)
          .join('\n\n')
      : '';
    const system = agent.prompt + memoryBlock +
      `\n\n[وضع فريق الوكلاء]: أنت العضو ${i + 1} من ${team.length} في فريق يعمل على هدف واحد. ركّز على تخصصك، وابنِ على مخرجات زملائك السابقين دون تكرارها، وأكمل ما ينقصها.${previous}` +
      FORMAT_INSTRUCTION;
    try {
      const text = (await callProvider(provider, model, system, [{ role: 'user', content: goal }], { generation: normalizeGeneration(body.generation) })).text;
      results.push({
        agentId: agent.id, name: agent.name, icon: agent.icon,
        provider: provider.id, model, text
      });
      outputs.push({ agent, content: text });
    } catch (err) {
      const message = sanitize(err && err.message, provider);
      results.push({
        agentId: agent.id, name: agent.name, icon: agent.icon,
        provider: provider.id, model, error: message
      });
      outputs.push({ agent, content: `(تعذر: ${message})` });
    }
  }

  // الخلاصة الموحدة
  let summary = '';
  const anySuccess = results.some(r => r.text);
  if (anySuccess) {
    const planner = team.find(a => a.id === 'planner') || team[0];
    const allOutputs = outputs
      .map(o => `--- ${o.agent.icon} ${o.agent.name} ---\n${o.content}`)
      .join('\n\n');
    const summarySystem = planner.prompt + memoryBlock +
      `\n\n[مخرجات جميع أعضاء الفريق]:\n${allOutputs}\n\n[مهمتك الآن]: اكتب الخلاصة الموحدة للفريق: أهم النتائج المتفق عليها، ثم الخطوات التالية العملية مرتبة بالأولوية، دون تكرار كل التفاصيل.` +
      FORMAT_INSTRUCTION;
    try {
      summary = (await callProvider(provider, model, summarySystem, [
        { role: 'user', content: 'لخّص عمل الفريق على الهدف التالي: ' + goal }
      ], { generation: normalizeGeneration(body.generation) })).text;
    } catch (err) {
      summary = '## خلاصة الفريق\n' + outputs
        .map(o => '- **' + o.agent.name + ':** ' +
          o.content.split('\n').filter(Boolean).slice(0, 2).join(' '))
        .join('\n') +
        `\n\n(تعذر توليد خلاصة ذكية: ${sanitize(err && err.message, provider)}، فجُمعت هذه الخلاصة محلياً من مخرجات الوكلاء.)`;
    }
  } else {
    summary = 'تعذر عمل جميع الوكلاء، راجع أخطاء كل وكيل في النتائج.';
  }

  sendJson(res, 200, { goal, provider: provider.id, model, results, summary });
}


/* ------------------------------------------------------------------ */
/* توليد الصور وقراءة الروابط                                           */
/* ------------------------------------------------------------------ */
async function handleImage(req, res) {
  const body = await readBody(req);
  const prompt = String(body.prompt || '').trim();
  if (!prompt) return sendError(res, 400, 'يلزم حقل prompt: وصف الصورة المطلوبة');
  if (prompt.length > 4000) return sendError(res, 400, 'وصف الصورة طويل جداً (الحد 4000 حرف)');
  const gemini = findProvider('gemini');
  const key = providerKey(gemini);
  if (!key) {
    return sendError(res, 400, 'توليد الصور يحتاج مفتاح Gemini على السيرفر: اضبط متغير البيئة GEMINI_API_KEY ثم أعد النشر');
  }
  const model = String(body.model || process.env.GEMINI_IMAGE_MODEL || 'gemini-2.5-flash-image');
  const data = await fetchJson(
    joinUrl(gemini.baseUrl, `/models/${encodeURIComponent(model)}:generateContent`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'] }
      })
    },
    gemini
  );
  const parts = (data.candidates && data.candidates[0] &&
    data.candidates[0].content && data.candidates[0].content.parts) || [];
  let image = null;
  const texts = [];
  for (const p of parts) {
    const inline = p.inlineData || p.inline_data;
    if (inline && inline.data && !image) {
      image = { mimeType: inline.mimeType || inline.mime_type || 'image/png', data: inline.data };
    }
    if (p.text) texts.push(p.text);
  }
  if (!image) {
    throw new Error('لم يعيد نموذج Gemini صورة لهذا الوصف، جرّب وصفاً آخر أو تحقق من اسم نموذج الصور GEMINI_IMAGE_MODEL');
  }
  return sendJson(res, 200, { provider: 'gemini', model, image, text: texts.join('\n').trim() });
}

async function handleFetchUrl(req, res) {
  const body = await readBody(req);
  let url = validatePublicUrl(body.url);
  const MAX_BYTES = 1048576;
  const MAX_TEXT = 20000;
  for (let hop = 0; hop <= 3; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let resp;
    try {
      resp = await fetch(url.toString(), {
        redirect: 'manual',
        headers: { 'User-Agent': 'AIAgentWorkspace/1.4 (+link reader)', 'Accept': 'text/html,text/plain,application/json' },
        signal: controller.signal
      });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return sendError(res, 504, 'انتهت مهلة جلب الرابط (15 ثانية)');
      }
      return sendError(res, 502, 'تعذر جلب الرابط: ' + sanitize(err && err.message));
    } finally {
      clearTimeout(timer);
    }
    if ([301, 302, 303, 307, 308].includes(resp.status)) {
      const loc = resp.headers.get('location');
      if (!loc || hop === 3) return sendError(res, 502, 'إعادة توجيه كثيرة أو غير صالحة من الرابط');
      url = validatePublicUrl(new URL(loc, url).toString());
      continue;
    }
    if (!resp.ok) return sendError(res, 502, `رد الموقع بخطأ HTTP ${resp.status} عند جلب الرابط`);
    const type = (resp.headers.get('content-type') || '').toLowerCase();
    if (type && !/(text\/html|text\/plain|application\/json|application\/xhtml)/.test(type)) {
      return sendError(res, 400, 'نوع محتوى الرابط غير مدعوم للقراءة النصية: ' + type.split(';')[0]);
    }
    const reader = resp.body && resp.body.getReader ? resp.body.getReader() : null;
    let raw = '';
    if (reader) {
      const decoder = new TextDecoder();
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > MAX_BYTES) {
          try { await reader.cancel(); } catch { /* تجاهل */ }
          return sendError(res, 413, 'محتوى الرابط أكبر من الحد المسموح (1MB)');
        }
        raw += decoder.decode(value, { stream: true });
      }
      raw += decoder.decode();
    } else {
      raw = await resp.text();
      if (new TextEncoder().encode(raw).length > MAX_BYTES) {
        return sendError(res, 413, 'محتوى الرابط أكبر من الحد المسموح (1MB)');
      }
    }
    const isHtml = /text\/html|application\/xhtml/.test(type) || /<html[\s>]/i.test(raw.slice(0, 2000));
    const parsed = isHtml ? htmlToText(raw) : { title: '', text: raw.trim() };
    if (!parsed.text) return sendError(res, 422, 'لم يُستخرج نص مقروء من هذا الرابط');
    const truncated = parsed.text.length > MAX_TEXT;
    return sendJson(res, 200, {
      url: url.toString(),
      title: parsed.title,
      text: truncated ? parsed.text.slice(0, MAX_TEXT) : parsed.text,
      truncated
    });
  }
  return sendError(res, 502, 'تعذر جلب الرابط');
}


/* ------------------------------------------------------------------ */
/* الموصلات: تنفيذ طلب HTTPS لوجهة موصل مع حماية SSRF صارمة            */
/* بيانات الاعتماد تصل من التطبيق في كل طلب ولا تُحفظ ولا تُسجَّل هنا.  */
/* ------------------------------------------------------------------ */
async function handleConnectorCall(req, res) {
  const body = await readBody(req, CHAT_MAX_BYTES);
  const method = String(body.method || 'GET').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    return sendError(res, 400, 'طريقة الطلب غير مدعومة للموصل');
  }
  let url;
  try { url = new URL(String(body.url || '').trim()); }
  catch { return sendError(res, 400, 'رابط الموصل غير صالح'); }
  if (url.protocol !== 'https:') {
    return sendError(res, 400, 'الموصلات تعمل عبر https فقط لأسباب أمنية');
  }
  if (url.username || url.password) {
    return sendError(res, 400, 'روابط الموصلات التي تحتوي بيانات دخول غير مسموحة');
  }
  if (isPrivateHost(url.hostname)) {
    return sendError(res, 400, 'وجهة الموصل تشير إلى عنوان خاص أو محلي، وهي محظورة لأسباب أمنية');
  }
  const headers = {};
  if (body.headers && typeof body.headers === 'object' && !Array.isArray(body.headers)) {
    const entries = Object.entries(body.headers);
    if (entries.length > 20) return sendError(res, 400, 'عدد ترويسات الموصل كبير جداً');
    for (const [k, v] of entries) {
      const name = String(k).trim();
      if (!/^[A-Za-z0-9-]+$/.test(name)) return sendError(res, 400, 'اسم ترويسة غير صالح: ' + name);
      if (/^(host|content-length|connection|cf-|x-forwarded)/i.test(name)) {
        return sendError(res, 400, 'ترويسة محظورة للموصلات: ' + name);
      }
      headers[name] = String(v).slice(0, 4000);
    }
  }
  let payload;
  if (method !== 'GET' && body.body !== undefined && body.body !== null) {
    payload = typeof body.body === 'string' ? body.body : JSON.stringify(body.body);
    if (new TextEncoder().encode(payload).length > 262144) {
      return sendError(res, 413, 'جسم طلب الموصل أكبر من الحد المسموح (256KB)');
    }
    if (!Object.keys(headers).some(h => h.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/json';
    }
  }
  const MAX_RESP = 262144;
  const MAX_TEXT = 60000;
  let current = url;
  for (let hop = 0; hop <= 3; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    let resp;
    try {
      resp = await fetch(current.toString(), {
        method: hop === 0 ? method : 'GET',
        headers,
        body: hop === 0 ? payload : undefined,
        redirect: 'manual',
        signal: controller.signal
      });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return sendError(res, 504, 'انتهت مهلة الاتصال بالموصل (20 ثانية)');
      }
      return sendError(res, 502, 'تعذر الاتصال بالموصل: ' + sanitize(err && err.message));
    } finally {
      clearTimeout(timer);
    }
    if ([301, 302, 303, 307, 308].includes(resp.status)) {
      const loc = resp.headers.get('location');
      if (!loc || hop === 3) return sendError(res, 502, 'إعادة توجيه كثيرة أو غير صالحة من الموصل');
      let next;
      try { next = new URL(loc, current); }
      catch { return sendError(res, 502, 'رابط إعادة التوجيه من الموصل غير صالح'); }
      if (next.protocol !== 'https:' || next.username || next.password || isPrivateHost(next.hostname)) {
        return sendError(res, 400, 'حُظرت إعادة توجيه الموصل إلى عنوان غير آمن');
      }
      current = next;
      continue;
    }
    const reader = resp.body && resp.body.getReader ? resp.body.getReader() : null;
    let raw = '';
    let truncated = false;
    if (reader) {
      const decoder = new TextDecoder();
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > MAX_RESP) {
          truncated = true;
          raw += decoder.decode(value.slice(0, Math.max(0, MAX_RESP - (total - value.length))), { stream: true });
          try { await reader.cancel(); } catch { /* تجاهل */ }
          break;
        }
        raw += decoder.decode(value, { stream: true });
      }
      raw += decoder.decode();
    } else {
      raw = await resp.text();
      if (raw.length > MAX_RESP) { truncated = true; raw = raw.slice(0, MAX_RESP); }
    }
    let data = null;
    try { data = JSON.parse(raw); } catch { /* نص */ }
    const text = data === null ? raw : undefined;
    return sendJson(res, 200, {
      status: resp.status,
      ok: resp.ok,
      contentType: resp.headers.get('content-type') || '',
      data: data === null ? undefined : data,
      text: text !== undefined && text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text,
      truncated: truncated || (text !== undefined && text.length > MAX_TEXT)
    });
  }
  return sendError(res, 502, 'تعذر تنفيذ طلب الموصل');
}

/* ------------------------------------------------------------------ */
/* صفحة الإدارة /admin (HTML عربي RTL مكتمل بذاته، دون أسرار)          */
/* الدخول الأساسي بحساب التطبيق للمشرف (ADMIN_EMAILS)، وخيار ثانوي     */
/* بمفتاح السيرفر؛ التوكن/المفتاح يُحفظ في sessionStorage فقط.         */
/* ------------------------------------------------------------------ */
const ADMIN_HTML = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>إدارة الوكيل الذكي</title>
<style>
  * { box-sizing: border-box; }
  body { margin:0; font-family: system-ui, "Segoe UI", Tahoma, Arial, sans-serif;
         background:#0b1220; color:#e6edf7; line-height:1.6; }
  .wrap { max-width:960px; margin:0 auto; padding:20px 14px 48px; }
  header { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; }
  h1 { font-size:1.5rem; margin:8px 0; }
  h2 { font-size:1.1rem; margin:0 0 12px; color:#9fd0ff; }
  .card { background:#121c30; border:1px solid #22345a; border-radius:14px;
          padding:18px; margin-top:16px; box-shadow:0 6px 24px rgba(0,0,0,.35); }
  label { display:block; margin:12px 0 6px; color:#b9c9e2; }
  label:first-of-type { margin-top:0; }
  input[type=password], input[type=email] { width:100%; padding:12px; border-radius:10px;
          border:1px solid #2c4470; background:#0b1220; color:#e6edf7;
          font-size:1rem; direction:ltr; text-align:left; }
  button { background:#2563eb; color:#fff; border:0; border-radius:10px; padding:11px 22px;
           font-size:1rem; cursor:pointer; margin-top:14px; }
  button:hover { background:#1d4ed8; }
  button:disabled { background:#334155; cursor:wait; }
  button.ghost { background:transparent; border:1px solid #2c4470; color:#cfe2ff; margin-top:0; }
  button.small { padding:8px 16px; font-size:.9rem; }
  .actions { display:flex; gap:10px; flex-wrap:wrap; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:12px; }
  .stat { background:#0b1220; border:1px solid #22345a; border-radius:12px; padding:14px; text-align:center; }
  .stat .v { font-size:1.25rem; font-weight:700; word-break:break-word; }
  .stat .k { color:#93a9c9; font-size:.85rem; margin-top:4px; }
  .ok { color:#4ade80; } .bad { color:#f87171; } .warn { color:#fbbf24; }
  .tablewrap { overflow-x:auto; }
  table { width:100%; border-collapse:collapse; font-size:.95rem; }
  th, td { padding:10px 8px; border-bottom:1px solid #22345a; text-align:right; white-space:nowrap; }
  th { color:#9fd0ff; }
  td.email { direction:ltr; text-align:left; }
  .badge { display:inline-block; padding:2px 10px; border-radius:999px; font-size:.8rem; }
  .badge.on { background:#14532d; color:#bbf7d0; }
  .badge.off { background:#3f2a12; color:#fde68a; }
  #msg { margin-top:12px; min-height:1.4em; }
  .hidden { display:none; }
  .muted { color:#93a9c9; font-size:.9rem; }
  details.alt { margin-top:18px; border-top:1px solid #22345a; padding-top:12px; }
  details.alt summary { cursor:pointer; color:#93a9c9; font-size:.9rem; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>🛠️ إدارة الوكيل الذكي</h1>
    <div class="actions hidden" id="topActions">
      <button class="ghost" id="refreshBtn" type="button">🔄 تحديث</button>
      <button class="ghost" id="logoutBtn" type="button">تسجيل خروج</button>
    </div>
  </header>

  <section class="card" id="loginCard">
    <h2>دخول الإدارة بحساب التطبيق</h2>
    <label for="emailInput">البريد الإلكتروني</label>
    <input type="email" id="emailInput" autocomplete="username" placeholder="name@example.com">
    <label for="passwordInput">كلمة مرور حساب التطبيق</label>
    <input type="password" id="passwordInput" autocomplete="current-password" placeholder="كلمة مرور حسابك في التطبيق">
    <button id="loginBtn" type="button">دخول</button>
    <p class="muted">الدخول للمشرفين فقط (بريدك ضمن قائمة المشرفين في إعدادات السيرفر). يُحفظ توكن الجلسة في جلسة المتصفح الحالية فقط (sessionStorage) ويُمسح عند تسجيل الخروج أو إغلاق التبويب، ولا تُحفظ كلمة المرور أبداً.</p>
    <details class="alt">
      <summary>الدخول بمفتاح السيرفر بدلاً من ذلك</summary>
      <label for="keyInput">مفتاح السيرفر (SERVER_API_KEY)</label>
      <input type="password" id="keyInput" autocomplete="off" placeholder="أدخل مفتاح السيرفر">
      <button class="small" id="keyLoginBtn" type="button">دخول بالمفتاح</button>
    </details>
    <p id="msg" role="alert"></p>
  </section>

  <main id="panel" class="hidden">
    <section class="card">
      <h2>حالة السيرفر</h2>
      <div class="grid" id="healthGrid"></div>
    </section>
    <section class="card">
      <h2>المزودون</h2>
      <div class="tablewrap"><table>
        <thead><tr><th>المزود</th><th>الحالة</th><th>النموذج الافتراضي</th></tr></thead>
        <tbody id="providersBody"></tbody>
      </table></div>
    </section>
    <section class="card">
      <h2>الحسابات (<span id="usersCount">0</span>)</h2>
      <div class="tablewrap"><table>
        <thead><tr><th>الاسم</th><th>البريد</th><th>تاريخ الإنشاء</th><th>آخر مزامنة</th><th>حجم المزامنة</th></tr></thead>
        <tbody id="usersBody"></tbody>
      </table></div>
      <p class="muted" id="usersEmpty"></p>
    </section>
    <p class="muted" id="updatedAt"></p>
  </main>
</div>
<script>
(function () {
  var TOKEN_NAME = 'admin_token';
  var KEY_NAME = 'admin_server_key';
  var loginCard = document.getElementById('loginCard');
  var panel = document.getElementById('panel');
  var topActions = document.getElementById('topActions');
  var msg = document.getElementById('msg');
  var emailInput = document.getElementById('emailInput');
  var passwordInput = document.getElementById('passwordInput');
  var keyInput = document.getElementById('keyInput');
  var loginBtn = document.getElementById('loginBtn');
  var keyLoginBtn = document.getElementById('keyLoginBtn');

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmtDate(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return esc(iso);
    return d.toLocaleString('ar', { dateStyle: 'medium', timeStyle: 'short' });
  }
  function fmtBytes(n) {
    if (!n) return '0 بايت';
    if (n < 1024) return n + ' بايت';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(2) + ' MB';
  }
  function requestJson(path, options) {
    return fetch(path, options || {}).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) {
          var err = new Error(data.error || ('HTTP ' + r.status));
          err.status = r.status;
          throw err;
        }
        return data;
      });
    }, function () {
      throw new Error('تعذر الاتصال بالسيرفر، تحقق من الاتصال وحاول مجدداً');
    });
  }
  function getJson(path, headers) {
    return requestJson(path, { headers: headers || {} });
  }
  function statCard(value, label, cls) {
    return '<div class="stat"><div class="v ' + (cls || '') + '">' + esc(value) +
      '</div><div class="k">' + esc(label) + '</div></div>';
  }

  function render(health, providers, stats) {
    var configured = (health.providersConfigured || []).join('، ') || 'لا يوجد';
    document.getElementById('healthGrid').innerHTML =
      statCard(health.ok ? 'يعمل ✓' : 'متعطل', 'الحالة', health.ok ? 'ok' : 'bad') +
      statCard(health.runtime || 'node', 'بيئة التشغيل') +
      statCard(health.storage || '—', 'التخزين') +
      statCard(health.dbReady ? 'جاهزة ✓' : 'غير جاهزة', 'قاعدة البيانات', health.dbReady ? 'ok' : 'warn') +
      statCard(configured, 'المزودون المهيأون') +
      statCard(stats.usersCount, 'عدد الحسابات');

    document.getElementById('providersBody').innerHTML =
      (providers.providers || []).map(function (p) {
        return '<tr><td>' + esc(p.name) + '</td><td>' +
          (p.configured
            ? '<span class="badge on">مهيأ ✓</span>'
            : '<span class="badge off">غير مهيأ</span>') +
          '</td><td dir="ltr" style="text-align:left">' + esc(p.defaultModel) + '</td></tr>';
      }).join('');

    document.getElementById('usersCount').textContent = stats.usersCount;
    document.getElementById('usersBody').innerHTML =
      (stats.users || []).map(function (u) {
        return '<tr><td>' + esc(u.name) + '</td><td class="email">' + esc(u.email) +
          '</td><td>' + fmtDate(u.createdAt) + '</td><td>' + fmtDate(u.lastSyncAt) +
          '</td><td>' + fmtBytes(u.syncBytes) + '</td></tr>';
      }).join('');
    document.getElementById('usersEmpty').textContent =
      stats.usersCount ? '' : 'لا توجد حسابات مسجلة بعد.';
    document.getElementById('updatedAt').textContent =
      'آخر تحديث: ' + new Date().toLocaleString('ar');
  }

  function showLogin(text, cls) {
    panel.classList.add('hidden');
    topActions.classList.add('hidden');
    loginCard.classList.remove('hidden');
    msg.textContent = text || '';
    msg.className = cls || '';
  }
  function clearSession() {
    sessionStorage.removeItem(TOKEN_NAME);
    sessionStorage.removeItem(KEY_NAME);
  }
  function savedHeaders() {
    var token = sessionStorage.getItem(TOKEN_NAME);
    if (token) return { 'Authorization': 'Bearer ' + token };
    var key = sessionStorage.getItem(KEY_NAME);
    if (key) return { 'X-Server-Key': key };
    return null;
  }

  // يجلب بيانات اللوحة بترويسات المصادقة المعطاة؛ عند النجاح يحفظ الجلسة،
  // وعند الفشل يمسحها ويعيد لشاشة الدخول برسالة عربية واضحة.
  function load(headers, saveSession) {
    msg.textContent = 'جارٍ التحقق…';
    msg.className = '';
    loginBtn.disabled = true;
    keyLoginBtn.disabled = true;
    return Promise.all([
      getJson('/health'),
      getJson('/providers', headers),
      getJson('/admin/stats', headers)
    ]).then(function (r) {
      if (saveSession) saveSession();
      loginCard.classList.add('hidden');
      panel.classList.remove('hidden');
      topActions.classList.remove('hidden');
      render(r[0], r[1], r[2]);
    }).catch(function (err) {
      clearSession();
      var text;
      if (err.status === 403) {
        text = 'هذا الحساب ليس مشرفاً، فلا يمكنه فتح الإدارة. سجّل الدخول بحساب المشرف.';
      } else if (err.status === 401) {
        text = 'بيانات الدخول غير صحيحة أو انتهت الجلسة، حاول مجدداً.';
      } else {
        text = 'تعذر الدخول: ' + err.message;
      }
      showLogin(text, 'bad');
    }).then(function () {
      loginBtn.disabled = false;
      keyLoginBtn.disabled = false;
    });
  }

  function loginWithAccount() {
    var email = emailInput.value.trim();
    var password = passwordInput.value;
    if (!email || !password) {
      msg.textContent = 'أدخل البريد الإلكتروني وكلمة المرور أولاً';
      msg.className = 'bad';
      return;
    }
    msg.textContent = 'جارٍ تسجيل الدخول…';
    msg.className = '';
    loginBtn.disabled = true;
    requestJson('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email, password: password })
    }).then(function (data) {
      passwordInput.value = '';
      if (!data.token) throw new Error('رد غير متوقع من السيرفر');
      return load({ 'Authorization': 'Bearer ' + data.token }, function () {
        sessionStorage.removeItem(KEY_NAME);
        sessionStorage.setItem(TOKEN_NAME, data.token);
      });
    }).catch(function (err) {
      passwordInput.value = '';
      loginBtn.disabled = false;
      if (err.status === 401) {
        showLogin('البريد الإلكتروني أو كلمة المرور غير صحيحة.', 'bad');
      } else if (err.status === 429) {
        showLogin('محاولات دخول كثيرة، انتظر دقيقة ثم حاول مجدداً.', 'bad');
      } else if (err.status === 503) {
        showLogin('قاعدة البيانات غير متاحة حالياً، حاول مجدداً بعد قليل.', 'bad');
      } else {
        showLogin('تعذر تسجيل الدخول: ' + err.message, 'bad');
      }
    });
  }

  loginBtn.addEventListener('click', loginWithAccount);
  [emailInput, passwordInput].forEach(function (input) {
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') loginWithAccount();
    });
  });
  keyLoginBtn.addEventListener('click', function () {
    var key = keyInput.value.trim();
    if (!key) { msg.textContent = 'أدخل مفتاح السيرفر أولاً'; msg.className = 'bad'; return; }
    load({ 'X-Server-Key': key }, function () {
      sessionStorage.removeItem(TOKEN_NAME);
      sessionStorage.setItem(KEY_NAME, key);
    });
  });
  keyInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') keyLoginBtn.click();
  });
  document.getElementById('refreshBtn').addEventListener('click', function () {
    var headers = savedHeaders();
    if (headers) load(headers, null);
  });
  document.getElementById('logoutBtn').addEventListener('click', function () {
    clearSession();
    passwordInput.value = '';
    keyInput.value = '';
    showLogin('تم تسجيل الخروج ومسح الجلسة من المتصفح.', 'ok');
  });

  var saved = savedHeaders();
  if (saved) load(saved, null);
})();
</script>
</body>
</html>
`;

// إحصائيات الإدارة: محمية بصلاحية الإدارة (مفتاح السيرفر أو توكن مشرف،
// انظر checkAdminAccess) ودون أي منهما الرد 401.
// لا تعيد كلمات المرور أو تجزئتها أو ملحها أو بيانات المزامنة أو أي مفتاح.
// دون DATABASE_URL تُقرأ الحسابات من ملف JSON (storage json-file)، وفشل Neon: 503.
function adminStats() {
  const users = db.users.map(u => ({
    name: u.name,
    email: u.email,
    createdAt: u.createdAt || null,
    lastSyncAt: u.sync ? (u.sync.updatedAt || null) : null,
    syncBytes: u.sync && u.sync.data
      ? Buffer.byteLength(JSON.stringify(u.sync.data), 'utf8')
      : 0
  }));
  return {
    usersCount: users.length,
    users,
    storage: DATABASE_URL ? 'neon-postgres' : 'json-file',
    dbReady
  };
}

/* ------------------------------------------------------------------ */
/* الخادم                                                              */
/* ------------------------------------------------------------------ */
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Server-Key',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS'
      });
      return res.end();
    }

    if (req.method === 'GET' && (path === '/health' || path === '/')) {
      return sendJson(res, 200, {
        ok: true,
        service: 'ai-agent-workspace-server',
        version: '1.4.0',
        providersConfigured: PROVIDERS.filter(isConfigured).map(p => p.id),
        storage: DATABASE_URL ? 'neon-postgres' : 'json-file',
        dbReady,
        time: new Date().toISOString()
      });
    }

    const ip = (req.socket && req.socket.remoteAddress) || 'unknown';

    if (req.method === 'GET' && path === '/admin') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(ADMIN_HTML),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'"
      });
      return res.end(ADMIN_HTML);
    }
    if (req.method === 'GET' && path === '/admin/stats') {
      if (authRateLimited(ip)) {
        return sendError(res, 429, 'محاولات كثيرة، انتظر دقيقة ثم حاول مجدداً');
      }
      const access = await checkAdminAccess(req);
      if (!access.ok) return sendError(res, access.status, access.error);
      if (!(await ensureDbReady())) {
        return sendError(res, 503, 'قاعدة البيانات السحابية غير متاحة حالياً، حاول مجدداً بعد قليل');
      }
      return sendJson(res, 200, adminStats());
    }

    // الحسابات والمزامنة تنتظر تحميل قاعدة Neon (إن ضُبطت) حتى لا تُفقد بيانات
    if (path.startsWith('/auth/') || path === '/sync') {
      if (!(await ensureDbReady())) {
        return sendError(res, 503, 'قاعدة البيانات السحابية غير متاحة حالياً، حاول مجدداً بعد قليل');
      }
    }

    // نقاط الحسابات: التسجيل والدخول بحد معدل أشد، دون مفتاح سيرفر
    if (req.method === 'POST' && (path === '/auth/register' || path === '/auth/login')) {
      if (authRateLimited(ip)) {
        return sendError(res, 429, 'محاولات كثيرة، انتظر دقيقة ثم حاول مجدداً');
      }
      return path === '/auth/register' ? await handleRegister(req, res) : await handleLogin(req, res);
    }
    // نقاط الحساب والمزامنة تتطلب توكن مستخدم صالحاً في Authorization: Bearer
    if (path === '/auth/me' || path === '/sync') {
      const user = userFromRequest(req);
      if (!user) return sendError(res, 401, 'يلزم تسجيل الدخول أولاً');
      if (req.method === 'GET' && path === '/auth/me') {
        return sendJson(res, 200, { user: publicUser(user) });
      }
      if (req.method === 'GET' && path === '/sync') {
        return sendJson(res, 200, {
          data: user.sync ? user.sync.data : null,
          updatedAt: user.sync ? user.sync.updatedAt : null
        });
      }
      if (req.method === 'PUT' && path === '/sync') return await handleSyncPut(req, res, user);
      return sendError(res, 404, 'نقطة نهاية غير موجودة');
    }

    if (rateLimited(ip)) {
      return sendError(res, 429, 'تجاوزت حد الطلبات، انتظر قليلاً ثم حاول مجدداً');
    }

    // /providers تقبل أيضاً توكن المشرف حتى تعمل صفحة الإدارة عند
    // الدخول بحساب التطبيق دون مفتاح السيرفر (لا تُكشف أي مفاتيح).
    if (req.method === 'GET' && path === '/providers') {
      if (!authorized(req)) {
        const access = await checkAdminAccess(req);
        if (!access.ok) return sendError(res, access.status, access.error);
      }
      return sendJson(res, 200, {
        providers: PROVIDERS.map(p => ({
          id: p.id,
          name: p.name,
          configured: isConfigured(p),
          defaultModel: p.model
        }))
      });
    }

    if (!authorized(req)) {
      return sendError(res, 401, 'غير مصرّح: يلزم مفتاح سيرفر صحيح في ترويسة X-Server-Key');
    }
    if (req.method === 'GET' && path === '/agents') {
      return sendJson(res, 200, {
        agents: AGENTS.map(a => ({ id: a.id, name: a.name, icon: a.icon, prompt: a.prompt }))
      });
    }
    if (req.method === 'POST' && path === '/chat') return await handleChat(req, res);
    if (req.method === 'POST' && path === '/team') return await handleTeam(req, res);
    if (req.method === 'POST' && path === '/image') return await handleImage(req, res);
    if (req.method === 'POST' && path === '/fetch-url') return await handleFetchUrl(req, res);
    if (req.method === 'POST' && path === '/connector/call') return await handleConnectorCall(req, res);

    return sendError(res, 404, 'نقطة نهاية غير موجودة. المتاح: GET /admin, GET /health, GET /providers, GET /agents, POST /chat, POST /team, POST /image, POST /fetch-url, POST /connector/call, POST /auth/register, POST /auth/login, GET /auth/me, GET/PUT /sync');
  } catch (err) {
    const status = (err && err.status) || 502;
    if (!res.headersSent) sendError(res, status, sanitize(err && err.message) || 'خطأ داخلي في السيرفر');
  }
});

server.listen(PORT, HOST, () => {
  const configured = PROVIDERS.filter(isConfigured).map(p => p.id);
  console.log(`AI Agent Workspace server listening on http://${HOST}:${PORT}`);
  console.log('Configured providers:', configured.length ? configured.join(', ') : '(none — set a provider API key env var)');
  console.log('Server API key auth:', SERVER_API_KEY ? 'enabled' : 'disabled (set SERVER_API_KEY to enable)');
  if (DATABASE_URL) {
    console.log('Accounts/sync storage: Neon Postgres via DATABASE_URL (loading…)');
  } else {
    console.log('Accounts/sync data file:', DATA_FILE, '| registered users:', db.users.length);
  }
});
