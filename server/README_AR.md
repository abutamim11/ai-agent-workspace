# سيرفر تطبيق الوكيل الذكي (AI Agent Workspace Server)

سيرفر Node.js خفيف **دون أي تبعيات خارجية** يربط تطبيق «الوكيل الذكي» بجميع مزودي الذكاء الاصطناعي، فتبقى مفاتيح المزودين على السيرفر ولا تحتاج إدخالها في الهاتف.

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

- `GET /health` — حالة السيرفر والمزودون المهيأون (دون مفتاح).
- `GET /providers` — كل المزودين وحالة تهيئتهم ونماذجهم الافتراضية (لا تُكشف أي مفاتيح).
- `GET /agents` — الوكلاء الأربعة الافتراضيون (planner, researcher, engineer, content).
- `POST /chat` — `{provider?, model?, agentId?, system?, memory?, messages:[{role,content}]}` ويعيد `{provider, model, agentId, text}`.
- `POST /team` — `{goal, provider?, model?, agents?, memory?}` يشغّل الوكلاء بالتتابع (كل وكيل يرى مخرجات السابقين) ويعيد `{results:[...], summary}`.

إن لم تُحدد `provider` يُستخدم أول مزود مهيأ. وإن ضبطت `SERVER_API_KEY` فيجب إرسال `Authorization: Bearer <المفتاح>` مع كل طلب عدا `/health`.

## التشغيل محلياً

يتطلب Node.js 18 أو أحدث. لا حاجة لأي `npm install` (لا توجد تبعيات).

```bash
cd server
GEMINI_API_KEY=مفتاحك SERVER_API_KEY=كلمة-سر-طويلة node server.js
```

أو انسخ `.env.example` إلى `.env` واملأه ثم شغّل بمتغيرات بيئتك. تحقق:

```bash
curl http://localhost:3000/health
curl -H "Authorization: Bearer كلمة-سر-طويلة" http://localhost:3000/providers
```

## النشر على Railway

1. ارفع مجلد `server/` إلى مستودع GitHub (أو ارفع المشروع كاملاً واختر Root Directory = `server`).
2. في Railway: **New Project → Deploy from GitHub repo** واختر المستودع.
3. في تبويب **Variables** أضف مفاتيح المزودين الذين تريدهم (مثل `GEMINI_API_KEY`) وأضف `SERVER_API_KEY` بكلمة سر طويلة من اختيارك.
4. في **Settings → Networking** اضغط **Generate Domain** لتحصل على رابط مثل `https://xxx.up.railway.app`.
5. افتح `الرابط/health` في المتصفح للتأكد.

## النشر على Render

1. ارفع مجلد `server/` إلى GitHub.
2. في Render: **New → Web Service** واربط المستودع، واختر Root Directory = `server` إن لزم.
3. Build Command: اتركه فارغاً (أو `npm install`، لا توجد تبعيات). Start Command: `node server.js`.
4. في **Environment** أضف مفاتيح المزودين و`SERVER_API_KEY`.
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

## الأمان

- لا تضع مفاتيح المزودين في الكود ولا في التطبيق؛ مكانها متغيرات بيئة السيرفر فقط.
- اضبط دائماً `SERVER_API_KEY` عند النشر على الإنترنت، واختره طويلاً وعشوائياً.
- السيرفر يفرض حداً لحجم الطلب ومهلة لنداءات المزودين وحد معدل لكل IP، ولا يسجّل المفاتيح ولا يظهرها في الأخطاء.
