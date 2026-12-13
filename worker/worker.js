/*
 * AI Agent Workspace — Cloudflare Worker
 * نسخة مكافئة لسيرفر Node (server/server.js) بنفس نقاط النهاية والردود،
 * تعمل على Cloudflare Workers المجانية دون بطاقة ودون نوم عند الخمول.
 *
 * الأسرار من متغيرات البيئة (Secrets في لوحة Cloudflare) فقط:
 * DATABASE_URL (Neon Postgres)، مفاتيح المزودين، SERVER_API_KEY، AUTH_SECRET.
 * لا توجد أي مفاتيح في الكود، ولا تُسجَّل الأسرار ولا تظهر في الأخطاء.
 *
 * التخزين: Neon Postgres عبر HTTP SQL API فقط (جدول app_state، نفس بنية JSON
 * الخاصة بسيرفر Node). غياب DATABASE_URL يجعل نقاط الحساب/المزامنة تعيد 503،
 * مع بقاء /health و/chat و/team عاملة.
 */

/* ------------------------------------------------------------------ */
/* الإعدادات من env                                                    */
/* ------------------------------------------------------------------ */
function cfg(env) {
  const num = (v, d) => {
    const n = parseInt(v || '', 10);
    return Number.isFinite(n) ? n : d;
  };
  return {
    serverApiKey: String(env.SERVER_API_KEY || '').trim(),
    // بريد المشرفين المسموح لهم بدخول الإدارة بحساب التطبيق (فواصل).
    // إن غاب المتغير أو فرغ فالافتراضي بريد مالك التطبيق.
    adminEmails: (() => {
      const list = String(env.ADMIN_EMAILS || '').split(',')
        .map(e => e.trim().toLowerCase()).filter(Boolean);
      return list.length ? list : ['baligh212@gmail.com'];
    })(),
    databaseUrl: String(env.DATABASE_URL || '').trim(),
    authSecret: String(env.AUTH_SECRET || '').trim(),
    maxBodyBytes: num(env.MAX_BODY_BYTES, 1048576),
    chatMaxBytes: num(env.CHAT_MAX_BYTES, 8388608),
    syncMaxBytes: num(env.SYNC_MAX_BYTES, 5242880),
    providerTimeoutMs: num(env.PROVIDER_TIMEOUT_MS, 120000),
    dbTimeoutMs: num(env.DB_TIMEOUT_MS, 15000),
    rateLimitPerMinute: num(env.RATE_LIMIT_PER_MINUTE, 60),
    authRateLimitPerMinute: num(env.AUTH_RATE_LIMIT_PER_MINUTE, 15)
  };
}

// إن غاب AUTH_SECRET وُلّد عشوائياً مرة واحدة لكل isolate (جلسات مؤقتة)؛
// اضبطه دائماً في Secrets عند النشر حتى تبقى الجلسات ثابتة.
let fallbackAuthSecret = null;
function authSecret(c) {
  if (c.authSecret) return c.authSecret;
  if (!fallbackAuthSecret) {
    fallbackAuthSecret = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    console.warn('[تحذير] AUTH_SECRET غير مضبوط: وُلّد سر عشوائي مؤقت، وستنتهي الجلسات عند إعادة نشر الـWorker أو تبدّل الـisolate. اضبط AUTH_SECRET في Secrets.');
  }
  return fallbackAuthSecret;
}

/* ------------------------------------------------------------------ */
/* المزودون (نفس سيرفر Node)                                           */
/* ------------------------------------------------------------------ */
function providers(env) {
  return [
    {
      id: 'gemini', name: 'Google Gemini', type: 'gemini',
      keyEnv: 'GEMINI_API_KEY',
      baseUrl: env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta',
      model: env.GEMINI_MODEL || 'gemini-3.5-flash-lite'
    },
    {
      id: 'openai', name: 'OpenAI', type: 'openai',
      keyEnv: 'OPENAI_API_KEY',
      baseUrl: env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
      model: env.OPENAI_MODEL || 'gpt-4o-mini'
    },
    {
      id: 'anthropic', name: 'Anthropic Claude', type: 'anthropic',
      keyEnv: 'ANTHROPIC_API_KEY',
      baseUrl: env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com/v1',
      model: env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-latest'
    },
    {
      id: 'deepseek', name: 'DeepSeek', type: 'openai',
      keyEnv: 'DEEPSEEK_API_KEY',
      baseUrl: env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
      model: env.DEEPSEEK_MODEL || 'deepseek-chat'
    },
    {
      id: 'groq', name: 'Groq', type: 'openai',
      keyEnv: 'GROQ_API_KEY',
      baseUrl: env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1',
      model: env.GROQ_MODEL || 'llama-3.3-70b-versatile'
    },
    {
      id: 'openrouter', name: 'OpenRouter', type: 'openai',
      keyEnv: 'OPENROUTER_API_KEY',
      baseUrl: env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1',
      model: env.OPENROUTER_MODEL || 'openai/gpt-4o-mini'
    },
    {
      id: 'xai', name: 'xAI Grok', type: 'openai',
      keyEnv: 'XAI_API_KEY',
      baseUrl: env.XAI_BASE_URL || 'https://api.x.ai/v1',
      model: env.XAI_MODEL || 'grok-3-mini'
    },
    {
      id: 'mistral', name: 'Mistral', type: 'openai',
      keyEnv: 'MISTRAL_API_KEY',
      baseUrl: env.MISTRAL_BASE_URL || 'https://api.mistral.ai/v1',
      model: env.MISTRAL_MODEL || 'mistral-small-latest'
    },
    {
      id: 'together', name: 'Together AI', type: 'openai',
      keyEnv: 'TOGETHER_API_KEY',
      baseUrl: env.TOGETHER_BASE_URL || 'https://api.together.xyz/v1',
      model: env.TOGETHER_MODEL || 'meta-llama/Llama-3.3-70B-Instruct-Turbo'
    },
    {
      // Ollama: على Workers لا يمكن الوصول إلى localhost؛ يُعدّ مهيأً فقط
      // عند ضبط OLLAMA_BASE_URL صراحة (مثلاً نفق عام إلى جهازك).
      id: 'ollama', name: 'Ollama (محلي)', type: 'openai',
      keyEnv: null,
      baseUrl: env.OLLAMA_BASE_URL || 'http://localhost:11434/v1',
      model: env.OLLAMA_MODEL || 'llama3.1',
      configured: () => Boolean(String(env.OLLAMA_BASE_URL || '').trim())
    }
  ];
}

function providerKey(env, p) {
  return p.keyEnv ? String(env[p.keyEnv] || '').trim() : '';
}
function isConfigured(env, p) {
  if (typeof p.configured === 'function') return p.configured();
  return Boolean(providerKey(env, p));
}
function findProvider(list, id) {
  if (!id) return null;
  const wanted = String(id).toLowerCase();
  return list.find(p => p.id === wanted) || null;
}

/* ------------------------------------------------------------------ */
/* الوكلاء الافتراضيون (نفس وكلاء التطبيق وسيرفر Node)                 */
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
const AGENT_ALIASES = { coder: 'engineer', writer: 'content' };

function findAgent(id) {
  if (!id) return null;
  const wanted = AGENT_ALIASES[String(id)] || String(id);
  return AGENTS.find(a => a.id === wanted) || null;
}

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
/* أدوات HTTP والتشفير                                                 */
/* ------------------------------------------------------------------ */
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Server-Key',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS'
};

function jsonResponse(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS }
  });
}
function errorResponse(status, message) {
  return jsonResponse(status, { error: message });
}

async function readBody(request, maxBytes) {
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > maxBytes) {
    throw Object.assign(new Error('حجم الطلب أكبر من الحد المسموح'), { status: 413 });
  }
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('جسم الطلب ليس JSON صالحاً'), { status: 400 });
  }
}

function bytesToHex(bytes) {
  return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
}
function hexToBytes(hex) {
  const out = new Uint8Array(Math.floor(String(hex || '').length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(String(hex).slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}
function base64url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function base64urlText(text) {
  return base64url(new TextEncoder().encode(text));
}
function base64urlDecodeText(s) {
  const b64 = String(s).replace(/-/g, '+').replace(/_/g, '/') +
    '='.repeat((4 - (String(s).length % 4)) % 4);
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, ch => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function timingSafeStrEqual(a, b) {
  const ba = new TextEncoder().encode(String(a || ''));
  const bb = new TextEncoder().encode(String(b || ''));
  if (!ba.length || ba.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

// حماية نقاط المزودين بمفتاح السيرفر: X-Server-Key، ويُقبل Bearer للتوافق الخلفي.
function authorized(request, c) {
  if (!c.serverApiKey) return true;
  if (timingSafeStrEqual(request.headers.get('x-server-key'), c.serverApiKey)) return true;
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  return timingSafeStrEqual(token, c.serverApiKey);
}

function bearerToken(request) {
  const header = request.headers.get('authorization') || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

function isAdmin(c, user) {
  return Boolean(user) && c.adminEmails.includes(String(user.email || '').toLowerCase());
}

// صلاحية الإدارة (/admin/stats و/providers من صفحة الإدارة): إما مفتاح
// السيرفر الصحيح، أو Bearer token حساب تطبيق صالح بريده ضمن ADMIN_EMAILS.
// يعيد { ok:true, db?, user? } أو { ok:false, status, error }:
// دون بيانات دخول أو بتوكن غير صالح 401، وحساب صالح غير مشرف 403.
async function checkAdminAccess(c, request) {
  if (c.serverApiKey && authorized(request, c)) return { ok: true };
  const token = bearerToken(request);
  if (!token) {
    return { ok: false, status: 401, error: 'غير مصرّح: سجّل الدخول بحساب مشرف أو أدخل مفتاح سيرفر صحيحاً' };
  }
  const db = await loadDb(c);
  if (!db) return { ok: false, status: 503, error: DB_UNAVAILABLE };
  const user = await verifyToken(c, db, token);
  if (!user) {
    return { ok: false, status: 401, error: 'جلسة غير صالحة أو منتهية، سجّل الدخول مجدداً' };
  }
  if (!isAdmin(c, user)) {
    return { ok: false, status: 403, error: 'هذا الحساب ليس مشرفاً، فلا يمكنه فتح الإدارة' };
  }
  return { ok: true, db, user };
}

// حد معدل تقريبي بذاكرة الـisolate (لا يتشارك بين الـisolates، لكنه يصد الإساءة
// الواضحة؛ حد Cloudflare نفسه وحدود المزودين يبقيان خط الدفاع الأساسي).
const rateBuckets = new Map();
const authRateBuckets = new Map();
function rateLimited(buckets, ip, limit) {
  if (!limit || limit <= 0) return false;
  const now = Date.now();
  const hits = (buckets.get(ip) || []).filter(t => t > now - 60000);
  hits.push(now);
  buckets.set(ip, hits);
  if (buckets.size > 10000) buckets.clear();
  return hits.length > limit;
}
function clientIp(request) {
  return request.headers.get('cf-connecting-ip') ||
    (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() ||
    'unknown';
}

/* ------------------------------------------------------------------ */
/* التخزين: Neon Postgres عبر HTTP SQL API فقط                         */
/* نفس جدول app_state ونفس بنية { users: [...] } في سيرفر Node.        */
/* الـWorker عديم الحالة: تُحمَّل البيانات عند كل طلب حساب/مزامنة       */
/* وتُحفظ كاملة بعد أي تعديل.                                          */
/* ------------------------------------------------------------------ */
function sanitizeDbError(c, err) {
  let out = String((err && err.message) || err || 'خطأ غير معروف');
  if (c.databaseUrl) {
    out = out.split(c.databaseUrl).join('***');
    try {
      const u = new URL(c.databaseUrl);
      if (u.password) out = out.split(decodeURIComponent(u.password)).join('***');
      if (u.username) out = out.split(decodeURIComponent(u.username)).join('***');
    } catch { /* سلسلة غير صالحة أصلاً */ }
  }
  return out.slice(0, 300);
}

function neonSqlEndpoint(c) {
  const u = new URL(c.databaseUrl);
  const host = u.hostname.replace(/-pooler(?=\.)/, '');
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  const port = isLocal && u.port ? ':' + u.port : '';
  return (isLocal ? 'http' : 'https') + '://' + host + port + '/sql';
}

async function neonQuery(c, query, params) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), c.dbTimeoutMs);
  let resp;
  try {
    resp = await fetch(neonSqlEndpoint(c), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Neon-Connection-String': c.databaseUrl
      },
      body: JSON.stringify({ query, params: params || [] }),
      signal: controller.signal
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('انتهت مهلة الاتصال بقاعدة بيانات Neon');
    throw new Error('تعذر الاتصال بقاعدة بيانات Neon: ' + sanitizeDbError(c, err));
  } finally {
    clearTimeout(timer);
  }
  const raw = await resp.text();
  let data = null;
  try { data = JSON.parse(raw); } catch { /* نص غير JSON */ }
  if (!resp.ok) {
    const msg = (data && (data.message || data.error)) || ('HTTP ' + resp.status);
    throw new Error('خطأ من قاعدة بيانات Neon: ' + sanitizeDbError(c, new Error(String(msg))));
  }
  return data || {};
}

const DB_UNAVAILABLE = 'قاعدة البيانات السحابية غير متاحة حالياً، حاول مجدداً بعد قليل';

// يحمّل قاعدة البيانات من Neon (ينشئ الجدول والصف الأول عند الحاجة).
// يعيد null عند غياب DATABASE_URL أو فشل الاتصال.
async function loadDb(c) {
  if (!c.databaseUrl) return null;
  try {
    await neonQuery(c,
      'CREATE TABLE IF NOT EXISTS app_state (' +
      'id text PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())'
    );
    const result = await neonQuery(c, 'SELECT data FROM app_state WHERE id = $1', ['main']);
    const rows = Array.isArray(result.rows) ? result.rows : [];
    if (rows.length && rows[0] && rows[0].data !== undefined && rows[0].data !== null) {
      const parsed = typeof rows[0].data === 'string' ? JSON.parse(rows[0].data) : rows[0].data;
      if (parsed && Array.isArray(parsed.users)) return parsed;
      return { users: [] };
    }
    const fresh = { users: [] };
    await neonQuery(c,
      'INSERT INTO app_state (id, data, updated_at) VALUES ($1, $2::jsonb, now()) ' +
      'ON CONFLICT (id) DO NOTHING',
      ['main', JSON.stringify(fresh)]
    );
    return fresh;
  } catch (err) {
    console.error('[خطأ] فشل الاتصال بقاعدة بيانات Neon:', sanitizeDbError(c, err));
    return null;
  }
}

async function saveDb(c, db) {
  await neonQuery(c,
    'INSERT INTO app_state (id, data, updated_at) VALUES ($1, $2::jsonb, now()) ' +
    'ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()',
    ['main', JSON.stringify(db)]
  );
}

async function dbReadyCheck(c) {
  if (!c.databaseUrl) return false;
  try {
    await neonQuery(c, 'SELECT 1');
    return true;
  } catch (err) {
    console.error('[خطأ] فشل فحص قاعدة بيانات Neon:', sanitizeDbError(c, err));
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* كلمات المرور والجلسات                                               */
/* PBKDF2-SHA256 عبر crypto.subtle؛ 10000 تكرار يناسب حد CPU المجاني   */
/* (10ms) ويُخزَّن العدد مع الملح. حسابات سيرفر Node القديمة (scrypt)  */
/* لا يمكن التحقق منها هنا لغياب scrypt في WebCrypto.                  */
/* ------------------------------------------------------------------ */
const PBKDF2_ITERATIONS = 10000;

async function hashPassword(password, saltHex, iterations) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: hexToBytes(saltHex),
      iterations: iterations || PBKDF2_ITERATIONS,
      hash: 'SHA-256'
    },
    key, 512
  );
  return bytesToHex(new Uint8Array(bits));
}

function publicUser(u) {
  return { id: u.id, name: u.name, email: u.email, createdAt: u.createdAt };
}

// توكن JWT بنفس صيغة سيرفر Node: HS256، صالح 30 يوماً
async function hmacSign(secret, data) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return base64url(new Uint8Array(sig));
}
async function signToken(c, user) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64urlText(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64urlText(JSON.stringify({
    sub: user.id, email: user.email, name: user.name,
    iat: now, exp: now + 30 * 24 * 60 * 60
  }));
  const sig = await hmacSign(authSecret(c), header + '.' + payload);
  return header + '.' + payload + '.' + sig;
}
async function verifyToken(c, db, token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const expected = await hmacSign(authSecret(c), parts[0] + '.' + parts[1]);
  if (!timingSafeStrEqual(parts[2], expected)) return null;
  let payload;
  try { payload = JSON.parse(base64urlDecodeText(parts[1])); }
  catch { return null; }
  if (!payload.sub || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
  return db.users.find(u => u.id === payload.sub) || null;
}
async function userFromRequest(c, db, request) {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  return verifyToken(c, db, token);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function handleRegister(c, db, request) {
  const body = await readBody(request, c.maxBodyBytes);
  const name = String(body.name || '').trim().slice(0, 80);
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!name) return errorResponse(400, 'يلزم إدخال الاسم');
  if (!EMAIL_RE.test(email)) return errorResponse(400, 'صيغة البريد الإلكتروني غير صحيحة');
  if (password.length < 8) return errorResponse(400, 'كلمة المرور يجب أن تكون 8 أحرف على الأقل');
  if (db.users.some(u => u.email === email)) {
    return errorResponse(409, 'يوجد حساب مسجل بهذا البريد الإلكتروني، سجّل الدخول بدلاً من ذلك');
  }
  const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  const user = {
    id: crypto.randomUUID(),
    name, email,
    salt,
    passHash: await hashPassword(password, salt, PBKDF2_ITERATIONS),
    passAlgo: 'pbkdf2-sha256',
    passIter: PBKDF2_ITERATIONS,
    createdAt: new Date().toISOString(),
    sync: null
  };
  db.users.push(user);
  try {
    await saveDb(c, db);
  } catch (err) {
    console.error('[خطأ] فشل حفظ الحساب:', sanitizeDbError(c, err));
    return errorResponse(502, 'تعذر حفظ الحساب في قاعدة البيانات، حاول مجدداً بعد قليل');
  }
  return jsonResponse(201, { token: await signToken(c, user), user: publicUser(user) });
}

async function handleLogin(c, db, request) {
  const body = await readBody(request, c.maxBodyBytes);
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const user = db.users.find(u => u.email === email) || null;
  // رسالة عامة واحدة حتى لا نكشف وجود الحساب من عدمه.
  // حسابات scrypt القديمة من سيرفر Node لا تُتحقق هنا (لا passIter لها).
  let ok = false;
  if (user && user.passIter) {
    const hash = await hashPassword(password, user.salt, user.passIter);
    ok = timingSafeStrEqual(hash, user.passHash);
  }
  if (!ok) return errorResponse(401, 'البريد الإلكتروني أو كلمة المرور غير صحيحة');
  return jsonResponse(200, { token: await signToken(c, user), user: publicUser(user) });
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

async function handleSyncPut(c, db, request, user) {
  const body = await readBody(request, c.syncMaxBytes);
  const data = sanitizeSyncData(body.data);
  if (!data) return errorResponse(400, 'يلزم حقل data: كائن بيانات المزامنة');
  const updatedAt = new Date().toISOString();
  user.sync = { data, updatedAt };
  try {
    await saveDb(c, db);
  } catch (err) {
    console.error('[خطأ] فشل حفظ بيانات المزامنة:', sanitizeDbError(c, err));
    return errorResponse(502, 'تعذر حفظ بيانات المزامنة في قاعدة البيانات، حاول مجدداً بعد قليل');
  }
  return jsonResponse(200, { ok: true, updatedAt });
}

/* ------------------------------------------------------------------ */
/* نداء المزودين (نفس سيرفر Node)                                      */
/* ------------------------------------------------------------------ */
function sanitize(env, c, text, provider) {
  let out = String(text || '');
  const key = provider ? providerKey(env, provider) : '';
  if (key) out = out.split(key).join('***');
  if (c.serverApiKey) out = out.split(c.serverApiKey).join('***');
  if (c.databaseUrl) out = out.split(c.databaseUrl).join('***');
  return out.slice(0, 500);
}

async function fetchJson(env, c, url, options, provider) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), c.providerTimeoutMs);
  let resp;
  try {
    resp = await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error(`انتهت مهلة الاتصال بالمزود ${provider.name}`);
    }
    throw new Error(`تعذر الاتصال بالمزود ${provider.name}: ${sanitize(env, c, err && err.message, provider)}`);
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
    throw new Error(`خطأ من المزود ${provider.name} (${resp.status}): ${sanitize(env, c, msg, provider)}`);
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

async function callProvider(env, c, provider, model, system, messages, options) {
  options = options || {};
  const attachments = options.attachments || [];
  const generation = options.generation || {};
  const key = providerKey(env, provider);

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
    const data = await fetchJson(env, c,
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
    const data = await fetchJson(env, c, joinUrl(provider.baseUrl, '/messages'), {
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

  // OpenAI-compatible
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
  const data = await fetchJson(env, c, joinUrl(provider.baseUrl, '/chat/completions'), {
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

function resolveProvider(env, list, requestedId) {
  if (requestedId) {
    const p = findProvider(list, requestedId);
    if (!p) {
      throw Object.assign(
        new Error(`مزود غير معروف: ${requestedId}. المزودون المدعومون: ${list.map(x => x.id).join(', ')}`),
        { status: 400 }
      );
    }
    if (!isConfigured(env, p)) {
      throw Object.assign(
        new Error(`المزود ${p.name} غير مهيأ على السيرفر: اضبط متغير البيئة ${p.keyEnv || 'OLLAMA_BASE_URL'} ثم أعد تشغيل السيرفر.`),
        { status: 400 }
      );
    }
    return p;
  }
  const p = list.find(x => isConfigured(env, x)) || null;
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

async function handleChat(env, c, list, request) {
  const body = await readBody(request, c.chatMaxBytes);
  const messages = normalizeMessages(body.messages);
  if (!messages) return errorResponse(400, 'يلزم حقل messages: مصفوفة غير فارغة من {role, content}');

  let agent = null;
  if (body.agentId) {
    agent = findAgent(body.agentId);
    if (!agent) return errorResponse(400, `وكيل غير معروف: ${body.agentId}`);
  }
  const provider = resolveProvider(env, list, body.provider);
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
  const result = await callProvider(env, c, provider, model, system, messages, options);
  return jsonResponse(200, {
    provider: provider.id,
    model,
    agentId: agent ? agent.id : null,
    text: result.text,
    sources: result.sources || []
  });
}

async function handleTeam(env, c, list, request) {
  const body = await readBody(request, c.maxBodyBytes);
  const goal = String(body.goal || '').trim();
  if (!goal) return errorResponse(400, 'يلزم حقل goal: هدف الفريق');

  let team;
  if (Array.isArray(body.agents) && body.agents.length) {
    team = body.agents.map(resolveAgent).filter(Boolean);
    if (!team.length) return errorResponse(400, 'لم يتم التعرف على أي وكيل في حقل agents');
  } else {
    team = AGENTS.slice();
  }

  const provider = resolveProvider(env, list, body.provider);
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
      const text = (await callProvider(env, c, provider, model, system, [{ role: 'user', content: goal }], { generation: normalizeGeneration(body.generation) })).text;
      results.push({
        agentId: agent.id, name: agent.name, icon: agent.icon,
        provider: provider.id, model, text
      });
      outputs.push({ agent, content: text });
    } catch (err) {
      const message = sanitize(env, c, err && err.message, provider);
      results.push({
        agentId: agent.id, name: agent.name, icon: agent.icon,
        provider: provider.id, model, error: message
      });
      outputs.push({ agent, content: `(تعذر: ${message})` });
    }
  }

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
      summary = (await callProvider(env, c, provider, model, summarySystem, [
        { role: 'user', content: 'لخّص عمل الفريق على الهدف التالي: ' + goal }
      ], { generation: normalizeGeneration(body.generation) })).text;
    } catch (err) {
      summary = '## خلاصة الفريق\n' + outputs
        .map(o => '- **' + o.agent.name + ':** ' +
          o.content.split('\n').filter(Boolean).slice(0, 2).join(' '))
        .join('\n') +
        `\n\n(تعذر توليد خلاصة ذكية: ${sanitize(env, c, err && err.message, provider)}، فجُمعت هذه الخلاصة محلياً من مخرجات الوكلاء.)`;
    }
  } else {
    summary = 'تعذر عمل جميع الوكلاء، راجع أخطاء كل وكيل في النتائج.';
  }

  return jsonResponse(200, { goal, provider: provider.id, model, results, summary });
}


/* ------------------------------------------------------------------ */
/* توليد الصور وقراءة الروابط                                           */
/* ------------------------------------------------------------------ */
async function handleImage(env, c, list, request) {
  const body = await readBody(request, c.maxBodyBytes);
  const prompt = String(body.prompt || '').trim();
  if (!prompt) return errorResponse(400, 'يلزم حقل prompt: وصف الصورة المطلوبة');
  if (prompt.length > 4000) return errorResponse(400, 'وصف الصورة طويل جداً (الحد 4000 حرف)');
  const gemini = findProvider(list, 'gemini');
  const key = providerKey(env, gemini);
  if (!key) {
    return errorResponse(400, 'توليد الصور يحتاج مفتاح Gemini على السيرفر: اضبط متغير البيئة GEMINI_API_KEY ثم أعد النشر');
  }
  const model = String(body.model || env.GEMINI_IMAGE_MODEL || 'gemini-2.5-flash-image');
  const data = await fetchJson(env, c,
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
  return jsonResponse(200, { provider: 'gemini', model, image, text: texts.join('\n').trim() });
}

async function handleFetchUrl(env, c, request) {
  const body = await readBody(request, c.maxBodyBytes);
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
        return errorResponse(504, 'انتهت مهلة جلب الرابط (15 ثانية)');
      }
      return errorResponse(502, 'تعذر جلب الرابط: ' + sanitize(env, c, err && err.message));
    } finally {
      clearTimeout(timer);
    }
    if ([301, 302, 303, 307, 308].includes(resp.status)) {
      const loc = resp.headers.get('location');
      if (!loc || hop === 3) return errorResponse(502, 'إعادة توجيه كثيرة أو غير صالحة من الرابط');
      url = validatePublicUrl(new URL(loc, url).toString());
      continue;
    }
    if (!resp.ok) return errorResponse(502, `رد الموقع بخطأ HTTP ${resp.status} عند جلب الرابط`);
    const type = (resp.headers.get('content-type') || '').toLowerCase();
    if (type && !/(text\/html|text\/plain|application\/json|application\/xhtml)/.test(type)) {
      return errorResponse(400, 'نوع محتوى الرابط غير مدعوم للقراءة النصية: ' + type.split(';')[0]);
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
          return errorResponse(413, 'محتوى الرابط أكبر من الحد المسموح (1MB)');
        }
        raw += decoder.decode(value, { stream: true });
      }
      raw += decoder.decode();
    } else {
      raw = await resp.text();
      if (new TextEncoder().encode(raw).length > MAX_BYTES) {
        return errorResponse(413, 'محتوى الرابط أكبر من الحد المسموح (1MB)');
      }
    }
    const isHtml = /text\/html|application\/xhtml/.test(type) || /<html[\s>]/i.test(raw.slice(0, 2000));
    const parsed = isHtml ? htmlToText(raw) : { title: '', text: raw.trim() };
    if (!parsed.text) return errorResponse(422, 'لم يُستخرج نص مقروء من هذا الرابط');
    const truncated = parsed.text.length > MAX_TEXT;
    return jsonResponse(200, {
      url: url.toString(),
      title: parsed.title,
      text: truncated ? parsed.text.slice(0, MAX_TEXT) : parsed.text,
      truncated
    });
  }
  return errorResponse(502, 'تعذر جلب الرابط');
}


/* ------------------------------------------------------------------ */
/* الموصلات: تنفيذ طلب HTTPS لوجهة موصل مع حماية SSRF صارمة            */
/* بيانات الاعتماد تصل من التطبيق في كل طلب ولا تُحفظ ولا تُسجَّل هنا.  */
/* ------------------------------------------------------------------ */
async function handleConnectorCall(env, c, request) {
  const body = await readBody(request, c.chatMaxBytes);
  const method = String(body.method || 'GET').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    return errorResponse(400, 'طريقة الطلب غير مدعومة للموصل');
  }
  let url;
  try { url = new URL(String(body.url || '').trim()); }
  catch { return errorResponse(400, 'رابط الموصل غير صالح'); }
  if (url.protocol !== 'https:') {
    return errorResponse(400, 'الموصلات تعمل عبر https فقط لأسباب أمنية');
  }
  if (url.username || url.password) {
    return errorResponse(400, 'روابط الموصلات التي تحتوي بيانات دخول غير مسموحة');
  }
  if (isPrivateHost(url.hostname)) {
    return errorResponse(400, 'وجهة الموصل تشير إلى عنوان خاص أو محلي، وهي محظورة لأسباب أمنية');
  }
  const headers = {};
  if (body.headers && typeof body.headers === 'object' && !Array.isArray(body.headers)) {
    const entries = Object.entries(body.headers);
    if (entries.length > 20) return errorResponse(400, 'عدد ترويسات الموصل كبير جداً');
    for (const [k, v] of entries) {
      const name = String(k).trim();
      if (!/^[A-Za-z0-9-]+$/.test(name)) return errorResponse(400, 'اسم ترويسة غير صالح: ' + name);
      if (/^(host|content-length|connection|cf-|x-forwarded)/i.test(name)) {
        return errorResponse(400, 'ترويسة محظورة للموصلات: ' + name);
      }
      headers[name] = String(v).slice(0, 4000);
    }
  }
  let payload;
  if (method !== 'GET' && body.body !== undefined && body.body !== null) {
    payload = typeof body.body === 'string' ? body.body : JSON.stringify(body.body);
    if (new TextEncoder().encode(payload).length > 262144) {
      return errorResponse(413, 'جسم طلب الموصل أكبر من الحد المسموح (256KB)');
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
        return errorResponse(504, 'انتهت مهلة الاتصال بالموصل (20 ثانية)');
      }
      return errorResponse(502, 'تعذر الاتصال بالموصل: ' + sanitize(env, c, err && err.message));
    } finally {
      clearTimeout(timer);
    }
    if ([301, 302, 303, 307, 308].includes(resp.status)) {
      const loc = resp.headers.get('location');
      if (!loc || hop === 3) return errorResponse(502, 'إعادة توجيه كثيرة أو غير صالحة من الموصل');
      let next;
      try { next = new URL(loc, current); }
      catch { return errorResponse(502, 'رابط إعادة التوجيه من الموصل غير صالح'); }
      if (next.protocol !== 'https:' || next.username || next.password || isPrivateHost(next.hostname)) {
        return errorResponse(400, 'حُظرت إعادة توجيه الموصل إلى عنوان غير آمن');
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
    return jsonResponse(200, {
      status: resp.status,
      ok: resp.ok,
      contentType: resp.headers.get('content-type') || '',
      data: data === null ? undefined : data,
      text: text !== undefined && text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text,
      truncated: truncated || (text !== undefined && text.length > MAX_TEXT)
    });
  }
  return errorResponse(502, 'تعذر تنفيذ طلب الموصل');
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
// غياب DATABASE_URL مع مفتاح السيرفر: storage none وقائمة فارغة (200)،
// وفشل Neon: 503. db المحمّلة أثناء التحقق من التوكن تُمرَّر حتى لا تُحمَّل مرتين.
async function handleAdminStats(c, loadedDb) {
  if (!c.databaseUrl) {
    return jsonResponse(200, { usersCount: 0, users: [], storage: 'none', dbReady: false });
  }
  const db = loadedDb || await loadDb(c);
  if (!db) return errorResponse(503, DB_UNAVAILABLE);
  const users = db.users.map(u => ({
    name: u.name,
    email: u.email,
    createdAt: u.createdAt || null,
    lastSyncAt: u.sync ? (u.sync.updatedAt || null) : null,
    syncBytes: u.sync && u.sync.data
      ? new TextEncoder().encode(JSON.stringify(u.sync.data)).length
      : 0
  }));
  return jsonResponse(200, {
    usersCount: users.length, users, storage: 'neon-postgres', dbReady: true
  });
}

/* ------------------------------------------------------------------ */
/* نقطة الدخول                                                         */
/* ------------------------------------------------------------------ */
export default {
  async fetch(request, env) {
    const c = cfg(env || {});
    const list = providers(env || {});
    try {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/+$/, '') || '/';

      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      if (request.method === 'GET' && (path === '/health' || path === '/')) {
        return jsonResponse(200, {
          ok: true,
          service: 'ai-agent-workspace-server',
          version: '1.4.0',
          runtime: 'cloudflare-worker',
          providersConfigured: list.filter(p => isConfigured(env, p)).map(p => p.id),
          storage: c.databaseUrl ? 'neon-postgres' : 'none',
          dbReady: await dbReadyCheck(c),
          time: new Date().toISOString()
        });
      }

      const ip = clientIp(request);

      if (request.method === 'GET' && path === '/admin') {
        return new Response(ADMIN_HTML, {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'"
          }
        });
      }
      if (request.method === 'GET' && path === '/admin/stats') {
        if (rateLimited(authRateBuckets, ip, c.authRateLimitPerMinute)) {
          return errorResponse(429, 'محاولات كثيرة، انتظر دقيقة ثم حاول مجدداً');
        }
        const access = await checkAdminAccess(c, request);
        if (!access.ok) return errorResponse(access.status, access.error);
        return await handleAdminStats(c, access.db);
      }

      // الحسابات والمزامنة: يلزم DATABASE_URL وقاعدة Neon متاحة، وإلا 503
      if (path.startsWith('/auth/') || path === '/sync') {
        const db = await loadDb(c);
        if (!db) return errorResponse(503, DB_UNAVAILABLE);

        if (request.method === 'POST' && (path === '/auth/register' || path === '/auth/login')) {
          if (rateLimited(authRateBuckets, ip, c.authRateLimitPerMinute)) {
            return errorResponse(429, 'محاولات كثيرة، انتظر دقيقة ثم حاول مجدداً');
          }
          return path === '/auth/register'
            ? await handleRegister(c, db, request)
            : await handleLogin(c, db, request);
        }
        if (path === '/auth/me' || path === '/sync') {
          const user = await userFromRequest(c, db, request);
          if (!user) return errorResponse(401, 'يلزم تسجيل الدخول أولاً');
          if (request.method === 'GET' && path === '/auth/me') {
            return jsonResponse(200, { user: publicUser(user) });
          }
          if (request.method === 'GET' && path === '/sync') {
            return jsonResponse(200, {
              data: user.sync ? user.sync.data : null,
              updatedAt: user.sync ? user.sync.updatedAt : null
            });
          }
          if (request.method === 'PUT' && path === '/sync') {
            return await handleSyncPut(c, db, request, user);
          }
          return errorResponse(404, 'نقطة نهاية غير موجودة');
        }
        return errorResponse(404, 'نقطة نهاية غير موجودة');
      }

      if (rateLimited(rateBuckets, ip, c.rateLimitPerMinute)) {
        return errorResponse(429, 'تجاوزت حد الطلبات، انتظر قليلاً ثم حاول مجدداً');
      }

      // /providers تقبل أيضاً توكن المشرف حتى تعمل صفحة الإدارة عند
      // الدخول بحساب التطبيق دون مفتاح السيرفر (لا تُكشف أي مفاتيح).
      if (request.method === 'GET' && path === '/providers') {
        if (!authorized(request, c)) {
          const access = await checkAdminAccess(c, request);
          if (!access.ok) return errorResponse(access.status, access.error);
        }
        return jsonResponse(200, {
          providers: list.map(p => ({
            id: p.id,
            name: p.name,
            configured: isConfigured(env, p),
            defaultModel: p.model
          }))
        });
      }

      if (!authorized(request, c)) {
        return errorResponse(401, 'غير مصرّح: يلزم مفتاح سيرفر صحيح في ترويسة X-Server-Key');
      }
      if (request.method === 'GET' && path === '/agents') {
        return jsonResponse(200, {
          agents: AGENTS.map(a => ({ id: a.id, name: a.name, icon: a.icon, prompt: a.prompt }))
        });
      }
      if (request.method === 'POST' && path === '/chat') return await handleChat(env, c, list, request);
      if (request.method === 'POST' && path === '/team') return await handleTeam(env, c, list, request);
      if (request.method === 'POST' && path === '/image') return await handleImage(env, c, list, request);
      if (request.method === 'POST' && path === '/fetch-url') return await handleFetchUrl(env, c, request);
      if (request.method === 'POST' && path === '/connector/call') return await handleConnectorCall(env, c, request);

      return errorResponse(404, 'نقطة نهاية غير موجودة. المتاح: GET /admin, GET /health, GET /providers, GET /agents, POST /chat, POST /team, POST /image, POST /fetch-url, POST /connector/call, POST /auth/register, POST /auth/login, GET /auth/me, GET/PUT /sync');
    } catch (err) {
      const status = (err && err.status) || 502;
      return errorResponse(status, sanitize(env || {}, c, err && err.message) || 'خطأ داخلي في السيرفر');
    }
  }
};
