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
    databaseUrl: String(env.DATABASE_URL || '').trim(),
    authSecret: String(env.AUTH_SECRET || '').trim(),
    maxBodyBytes: num(env.MAX_BODY_BYTES, 1048576),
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
      model: env.GEMINI_MODEL || 'gemini-2.5-flash'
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
const SYNC_KEYS = ['agents', 'messages', 'tasks', 'memory', 'activeAgentId', 'teamMode', 'provider', 'model'];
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

async function callProvider(env, c, provider, model, system, messages) {
  const key = providerKey(env, provider);

  if (provider.type === 'gemini') {
    const contents = messages
      .filter(m => m.role === 'user' || m.role === 'assistant')
      .map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }]
      }));
    const body = { contents };
    if (system) body.system_instruction = { parts: [{ text: system }] };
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
    return text;
  }

  if (provider.type === 'anthropic') {
    const msgs = messages
      .filter(m => m.role === 'user' || m.role === 'assistant')
      .map(m => ({ role: m.role, content: m.content }));
    const body = { model, max_tokens: 4096, messages: msgs };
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
    return text;
  }

  // OpenAI-compatible
  const msgs = [];
  if (system) msgs.push({ role: 'system', content: system });
  for (const m of messages) msgs.push({ role: m.role, content: m.content });
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  const data = await fetchJson(env, c, joinUrl(provider.baseUrl, '/chat/completions'), {
    method: 'POST',
    headers,
    body: JSON.stringify({ model, messages: msgs })
  }, provider);
  const choice = data.choices && data.choices[0];
  let content = choice && choice.message ? choice.message.content : '';
  if (Array.isArray(content)) {
    content = content.map(p => (p && (p.text || p.content)) || '').join('\n');
  }
  const text = String(content || '').trim();
  if (!text) throw new Error(`رد فارغ من المزود ${provider.name}`);
  return text;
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
  const body = await readBody(request, c.maxBodyBytes);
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

  const text = await callProvider(env, c, provider, model, system, messages);
  return jsonResponse(200, {
    provider: provider.id,
    model,
    agentId: agent ? agent.id : null,
    text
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
      const text = await callProvider(env, c, provider, model, system, [{ role: 'user', content: goal }]);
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
      summary = await callProvider(env, c, provider, model, summarySystem, [
        { role: 'user', content: 'لخّص عمل الفريق على الهدف التالي: ' + goal }
      ]);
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
          version: '1.3.0',
          runtime: 'cloudflare-worker',
          providersConfigured: list.filter(p => isConfigured(env, p)).map(p => p.id),
          storage: c.databaseUrl ? 'neon-postgres' : 'none',
          dbReady: await dbReadyCheck(c),
          time: new Date().toISOString()
        });
      }

      const ip = clientIp(request);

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
      if (!authorized(request, c)) {
        return errorResponse(401, 'غير مصرّح: يلزم مفتاح سيرفر صحيح في ترويسة X-Server-Key');
      }

      if (request.method === 'GET' && path === '/providers') {
        return jsonResponse(200, {
          providers: list.map(p => ({
            id: p.id,
            name: p.name,
            configured: isConfigured(env, p),
            defaultModel: p.model
          }))
        });
      }
      if (request.method === 'GET' && path === '/agents') {
        return jsonResponse(200, {
          agents: AGENTS.map(a => ({ id: a.id, name: a.name, icon: a.icon, prompt: a.prompt }))
        });
      }
      if (request.method === 'POST' && path === '/chat') return await handleChat(env, c, list, request);
      if (request.method === 'POST' && path === '/team') return await handleTeam(env, c, list, request);

      return errorResponse(404, 'نقطة نهاية غير موجودة. المتاح: GET /health, GET /providers, GET /agents, POST /chat, POST /team, POST /auth/register, POST /auth/login, GET /auth/me, GET/PUT /sync');
    } catch (err) {
      const status = (err && err.status) || 502;
      return errorResponse(status, sanitize(env || {}, c, err && err.message) || 'خطأ داخلي في السيرفر');
    }
  }
};
