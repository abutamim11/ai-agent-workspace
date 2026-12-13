# سيرفر تطبيق الوكيل الذكي (AI Agent Workspace Server)

سيرفر Node.js خفيف **دون أي تبعيات خارجية** يربط تطبيق «الوكيل الذكي» بجميع مزودي الذكاء الاصطناعي، فتبقى مفاتيح المزودين على السيرفر ولا تحتاج إدخالها في الهاتف.

> **مسار النشر المجاني المعتمد: Cloudflare Workers + Neon** (دون بطاقة ودون نوم عند الخمول)، لأن Koyeb ألغى الخطة المجانية للحسابات الجديدة وRender يطلب بطاقة تحقق حتى للخطة المجانية. توجد نسخة Worker مكافئة تماماً في مجلد [`worker/`](../worker/README_AR.md) بنفس نقاط النهاية والردود؛ انشرها من هناك. أقسام Koyeb/Render بالأسفل تبقى مرجعاً فقط إن تغيّرت سياساتهما.

## المزودون المدعومون

| المزود | متغير المفتاح | النموذج الافتراضي |
|---|---|---|
| Google Gemini | `GEMINI_API_KEY` | gemini-2.5-flash |
| OpenAI | `OPENAI_API_KEY` | gpt-4o-mini |
| Anthropic Claude | `ANTHROPIC_API_KEY` | claude-3-5-sonnet-latest |
| DeepSeek | `DEEPSEEK_API_KEY` | deepseek-chat |
| Groq | `GROQ_API_KEY` | llama-3.3-70b-versatile |
| OpenRouter | `OPENROUTER_API_KEY` | openai/gpt-4o-mini |
| xAI Grok | `XAI_API_KEY` | grok-3-mini |
| Mistral | `MISTRAL_API_KEY` | mistral-small-latest |
| Together AI | `TOGETHER_API_KEY` | meta-llama/Llama-3.3-70B-Instruct-Turbo |
| Ollama (محلي، دون مفتاح) | `OLLAMA_BASE_URL` | llama3.1 |

يمكن تغيير نموذج أي مزود بمتغير مثل `OPENAI_MODEL`، وعنوانه الأساسي بمتغير مثل `OPENAI_BASE_URL`. كل المتغيرات موجودة في ملف `.env.example`.

## نقاط النهاية

- `GET /admin` — صفحة إدارة عربية (حالة السيرفر والمزودون وإحصائيات الحسابات والمزامنة) تُفتح في المتصفح ويُدخل إليها بحساب التطبيق نفسه (البريد وكلمة المرور) للمشرفين فقط ممن بريدهم ضمن متغير `ADMIN_EMAILS` (قائمة بفواصل، وافتراضيه `baligh212@gmail.com` إن غاب)، مع خيار ثانوي للدخول بمفتاح السيرفر `SERVER_API_KEY`؛ يُحفظ توكن الجلسة/المفتاح في جلسة المتصفح فقط، وبياناتها من `GET /admin/stats` المحمية بصلاحية الإدارة نفسها (مفتاح السيرفر أو توكن مشرف، وكذلك `GET /providers`) دون كلمات مرور أو بيانات مزامنة.
- `GET /health` — حالة السيرفر والمزودون المهيأون (دون مفتاح).
- `GET /providers` — كل المزودين وحالة تهيئتهم ونماذجهم الافتراضية (لا تُكشف أي مفاتيح).
- `GET /agents` — الوكلاء الأربعة الافتراضيون (planner, researcher, engineer, content).
- `POST /chat` — `{provider?, model?, agentId?, system?, memory?, messages:[{role,content}]}` ويعيد `{provider, model, agentId, text}`.
- `POST /team` — `{goal, provider?, model?, agents?, memory?}` يشغّل الوكلاء بالتتابع (كل وكيل يرى مخرجات السابقين) ويعيد `{results:[...], summary}`.

إن لم تُحدد `provider` يُستخدم أول مزود مهيأ. وإن ضبطت `SERVER_API_KEY` فيجب إرسال مفتاح السيرفر في ترويسة `X-Server-Key` مع طلبات المزودين (ويُقبل أيضاً في `Authorization: Bearer` للتوافق الخلفي)، عدا `/health`.

## الحسابات والتخزين السحابي

- `POST /auth/register` — `{name, email, password}` إنشاء حساب (كلمة المرور 8 أحرف على الأقل، والبريد المكرر يعيد 409). يعيد `{token, user}`.
- `POST /auth/login` — `{email, password}` تسجيل دخول، ويعيد `{token, user}`. البيانات الخاطئة تعيد 401 برسالة عامة.
- `GET /auth/me` — بيانات المستخدم الحالي بتوكنه.
- `GET /sync` — يعيد `{data, updatedAt}` نسخة بيانات المستخدم السحابية (أو `data: null` إن لم يزامن بعد).
- `PUT /sync` — `{data}` يحفظ نسخة المستخدم (الوكلاء، المحادثة، المهام، الذاكرة، الإعدادات — دون أي مفاتيح API) ويعيد `updatedAt` الجديد. آخر كتابة تفوز.

كلمات المرور تُحفظ مجزأة بـscrypt مع salt عشوائي ولا تُخزن أصلية أبداً. الجلسة توكن موقّع HMAC-SHA256 صالح 30 يوماً يُرسل في `Authorization: Bearer`، وسر التوقيع من متغير `AUTH_SECRET` (إن غاب وُلّد عشوائياً عند الإقلاع مع تحذير، وانتهت الجلسات عند إعادة التشغيل، فاضبطه دائماً عند النشر). نقاط الحساب والمزامنة تتطلب توكن مستخدم صالحاً، ومحاولات الدخول والتسجيل محدودة المعدل لكل IP.

للحفظ وضعان بنفس بنية البيانات:

- **Neon Postgres (الموصى به للنشر المجاني):** إن ضُبط `DATABASE_URL` حُفظت الحسابات وبيانات المزامنة كاملة في جدول `app_state` واحد في Neon عبر HTTP SQL API، فيبقى التخزين دائماً حتى لو كان قرص منصة النشر مؤقتاً (مثل Koyeb المجاني). سلسلة الاتصال سرية: ضعها في متغيرات بيئة خدمة النشر فقط، ولا ترفعها إلى GitHub ولا تشاركها.
- **ملف JSON (محلي):** إن غاب `DATABASE_URL` حُفظت البيانات في ملف واحد مساره `DATA_FILE` (افتراضياً `server/data/db.json`، ويُنشأ مجلده تلقائياً والكتابة ذرية). **تنبيه:** عند النشر السحابي دون Neon يجب إضافة **قرص دائم (Volume)** وتوجيه `DATA_FILE` إليه (مثلاً `DATA_FILE=/data/db.json`) وإلا فُقدت الحسابات عند كل إعادة نشر. محلياً يكفي الافتراضي.

## التشغيل محلياً

يتطلب Node.js 18 أو أحدث. لا حاجة لأي `npm install` (لا توجد تبعيات).

```bash
cd server
GEMINI_API_KEY=مفتاحك SERVER_API_KEY=كلمة-سر-طويلة AUTH_SECRET=سر-جلسات-طويل node server.js
```

أو انسخ `.env.example` إلى `.env` واملأه ثم شغّل بمتغيرات بيئتك. تحقق:

```bash
curl http://localhost:3000/health
curl -H "Authorization: Bearer كلمة-سر-طويلة" http://localhost:3000/providers
```

## النشر المجاني: Koyeb + Neon (الموصى به)

سيرفر مجاني على **Koyeb** وقاعدة بيانات Postgres مجانية على **Neon**، فتبقى الحسابات والمزامنة محفوظة رغم أن قرص Koyeb مؤقت.

**أولاً: قاعدة بيانات Neon**
1. أنشئ حساباً ومشروع Postgres مجانياً على [neon.tech](https://neon.tech).
2. من لوحة المشروع انسخ **سلسلة الاتصال (Connection string)** كاملة (تبدأ بـ`postgresql://`). عاملها ككلمة سر: لا تنشرها ولا ترفعها إلى GitHub.

**ثانياً: خدمة Koyeb**
1. ارفع المشروع إلى GitHub (مجلد `server/` داخله)، ثم أنشئ حساباً على [koyeb.com](https://www.koyeb.com).
2. **Create Service → GitHub** واختر المستودع، واجعل **Root Directory** هو `server` (أو ابنِ من `Dockerfile` الموجود في مجلد `server` إن اخترت البناء بـDocker).
3. نوع الخدمة **Web Service** على الخطة المجانية، ومنفذ الخدمة يقرأه السيرفر من متغير `PORT` الذي تضبطه المنصة.
4. في متغيرات البيئة (Environment variables) أضف:
   - `DATABASE_URL` = سلسلة اتصال Neon التي نسختها.
   - `GEMINI_API_KEY` = مفتاح Gemini، وأي مفاتيح مزودين آخرين تريدهم (مثل `OPENAI_API_KEY`).
   - `SERVER_API_KEY` = كلمة سر طويلة من اختيارك (ستدخلها نفسها في التطبيق).
   - `AUTH_SECRET` = كلمة سر طويلة أخرى ثابتة لتوقيع جلسات الحسابات.
5. انشر الخدمة، ثم افتح `رابط-الخدمة/health` للتأكد: يجب أن يظهر `"storage":"neon-postgres"` و`"dbReady":true`.
6. في التطبيق أدخل رابط خدمة Koyeb ومفتاح السيرفر كما في قسم «ربط التطبيق بالسيرفر» بالأسفل، ثم أنشئ حسابك من قسم الحساب والتخزين السحابي.

**ملاحظة النوم عند الخمول:** الخدمة المجانية على Koyeb قد تنام بعد فترة خمول، فأول طلب بعد النوم يتأخر قليلاً حتى تستيقظ الخدمة، ثم تعمل طبيعياً. وقاعدة Neon المجانية تستيقظ تلقائياً عند أول اتصال أيضاً.

## النشر على Railway

1. ارفع مجلد `server/` إلى مستودع GitHub (أو ارفع المشروع كاملاً واختر Root Directory = `server`).
2. في Railway: **New Project → Deploy from GitHub repo** واختر المستودع.
3. في تبويب **Variables** أضف مفاتيح المزودين الذين تريدهم (مثل `GEMINI_API_KEY`) وأضف `SERVER_API_KEY` و`AUTH_SECRET` بكلمتي سر طويلتين من اختيارك. وللحسابات والمزامنة أضف **Volume** من إعدادات الخدمة واربطه بمجلد مثل `/data` ثم اضبط `DATA_FILE=/data/db.json` حتى لا تُفقد الحسابات عند إعادة النشر.
4. في **Settings → Networking** اضغط **Generate Domain** لتحصل على رابط مثل `https://xxx.up.railway.app`.
5. افتح `الرابط/health` في المتصفح للتأكد.

## النشر على Render

1. ارفع مجلد `server/` إلى GitHub.
2. في Render: **New → Web Service** واربط المستودع، واختر Root Directory = `server` إن لزم.
3. Build Command: اتركه فارغاً (أو `npm install`، لا توجد تبعيات). Start Command: `node server.js`.
4. في **Environment** أضف مفاتيح المزودين و`SERVER_API_KEY` و`AUTH_SECRET`. وللحسابات والمزامنة أضف **Persistent Disk** (متاح في الخطط المدفوعة) واربطه بمجلد مثل `/data` ثم اضبط `DATA_FILE=/data/db.json`.
5. بعد النشر افتح `رابط-الخدمة/health` للتأكد. (الخطة المجانية قد تنام الخدمة بعد خمول، فأول طلب قد يتأخر.)

## النشر على VPS

```bash
# على الخادم (Ubuntu مثلاً) بعد تثبيت Node.js 20
git clone <مستودعك> && cd <المجلد>/server
GEMINI_API_KEY=... SERVER_API_KEY=... PORT=3000 node server.js
```

للتشغيل الدائم استخدم مدير عمليات مثل `pm2 start server.js --name ai-agent-server` أو خدمة systemd، وضع السيرفر خلف Nginx مع شهادة HTTPS (Let's Encrypt). يوجد أيضاً `Dockerfile` جاهز: `docker build -t ai-agent-server . && docker run -p 3000:3000 -e GEMINI_API_KEY=... -e SERVER_API_KEY=... ai-agent-server`.

## ربط التطبيق بالسيرفر

1. افتح التطبيق → تبويب **الوكلاء ⚙️** → قسم **«🖥️ السيرفر»**.
2. أدخل **رابط السيرفر** (مثل `https://xxx.up.railway.app` دون شرطة أخيرة).
3. أدخل **مفتاح السيرفر** نفسه الذي ضبطته في `SERVER_API_KEY`.
4. اختر **المزود**: «تلقائي» لأول مزود مهيأ، أو مزوداً بعينه.
5. اضغط **«اختبار الاتصال»** للتأكد وعرض المزودين المهيأين، ثم **«حفظ إعدادات السيرفر»**.

بعدها يعمل الإرسال الفردي ووضع فريق الوكلاء عبر السيرفر بالمزود المختار، دون حاجة لمفتاح Gemini على الهاتف. وإن حذفت رابط السيرفر عاد التطبيق للعمل مباشرة بمفتاح Gemini المحفوظ على الجهاز.

للحساب والتخزين السحابي: في التطبيق → تبويب **الوكلاء ⚙️** → قسم **«👤 الحساب والتخزين السحابي»** أنشئ حسابك أو سجّل دخولك (بعد ضبط رابط السيرفر)، فتُزامن بياناتك (الوكلاء والمحادثة والمهام والذاكرة) مع حسابك على السيرفر، تلقائياً عند التغيير إن فعّلت المزامنة التلقائية، أو يدوياً بزر «مزامنة الآن». لا تُرفع مفاتيح API أبداً.

## الأمان

- لا تضع مفاتيح المزودين في الكود ولا في التطبيق؛ مكانها متغيرات بيئة السيرفر فقط.
- اضبط دائماً `SERVER_API_KEY` عند النشر على الإنترنت، واختره طويلاً وعشوائياً.
- السيرفر يفرض حداً لحجم الطلب ومهلة لنداءات المزودين وحد معدل لكل IP، ولا يسجّل المفاتيح ولا يظهرها في الأخطاء.


## ميزات v1.4.0

- `POST /chat` يقبل `attachments` (حتى 4 صور base64، نحو 2MB للصورة) للمزودين الداعمين للرؤية (Gemini وClaude وOpenAI وOpenRouter وxAI)، و`webSearch:true` لبحث الويب الحي مع Gemini (يعيد `sources`)، و`generation:{temperature,maxTokens}`.
- `POST /image` — `{prompt, model?}` توليد صورة بنموذج Gemini للصور (`GEMINI_IMAGE_MODEL`، افتراضي `gemini-2.5-flash-image`) ويعيد `{image:{mimeType,data}, text}`. محمي بمفتاح السيرفر.
- `POST /fetch-url` — `{url}` قراءة رابط عام واستخراج نصه مع حماية SSRF (http/https فقط، رفض العناوين الخاصة/المحلية، حد 1MB ومهلة 15 ثانية). محمي بمفتاح السيرفر.
- `POST /connector/call` — تنفيذ طلب موصلات التطبيق (GitHub وNotion وTelegram وWebhooks والطقس وREST وMeta وGoogle وMicrosoft) عبر https فقط مع حماية SSRF صارمة وقصّ الرد. بيانات اعتماد الموصلات تصل من التطبيق في كل طلب ولا تُحفظ على السيرفر ولا تُسجَّل. محمي بمفتاح السيرفر.
