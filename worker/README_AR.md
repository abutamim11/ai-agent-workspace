# سيرفر الوكيل الذكي على Cloudflare Workers (المسار المجاني المعتمد)

نسخة مكافئة لسيرفر Node (`server/server.js`) بنفس نقاط النهاية والردود، تعمل على **Cloudflare Workers المجانية دون بطاقة ودون نوم عند الخمول**، والحسابات والمزامنة محفوظة في **Neon Postgres** المجانية. هذا هو مسار النشر المجاني المعتمد، لأن Koyeb ألغى الخطة المجانية للحسابات الجديدة وRender يطلب بطاقة تحقق حتى للخطة المجانية.

## النشر من لوحة Cloudflare (الأسهل)

1. أنشئ حساباً مجانياً على [cloudflare.com](https://www.cloudflare.com) وسجّل الدخول.
2. من القائمة: **Workers & Pages → Create → Create Worker**، وسمِّه `ai-agent-server`، ثم **Deploy** (سينشر كوداً افتراضياً أولاً).
3. اضغط **Edit code**، احذف الكود الافتراضي كله، والصق محتوى ملف `worker.js` كاملاً، ثم **Deploy**.
4. ارجع إلى صفحة الـWorker: **Settings → Variables and Secrets → Add**، وأضف الأسرار الأربعة (اختر نوع **Secret** لكل واحد):
   - `DATABASE_URL` = سلسلة اتصال Neon كاملة (من مشروعك على neon.tech، زر **Connect**).
   - `GEMINI_API_KEY` = مفتاح Gemini (وأي مفاتيح مزودين آخرين تريدهم بنفس الطريقة، مثل `OPENAI_API_KEY`).
   - `SERVER_API_KEY` = كلمة سر طويلة من اختيارك (ستدخلها نفسها في التطبيق).
   - `AUTH_SECRET` = كلمة سر طويلة أخرى ثابتة لتوقيع جلسات الحسابات.
5. بعد حفظ الأسرار اضغط **Deploy** إن طلبت اللوحة ذلك، ثم افتح `https://ai-agent-server.<حسابك>.workers.dev/health` للتأكد: يجب أن يظهر `"storage":"neon-postgres"` و`"dbReady":true` والمزودون المهيأون.
6. في التطبيق أدخل رابط الـWorker ومفتاح السيرفر (`SERVER_API_KEY`) كما في `server/README_AR.md`، ثم أنشئ حسابك من قسم الحساب والتخزين السحابي.

## النشر بـWrangler (بديل)

```bash
cd worker
npx wrangler login
npx wrangler deploy
npx wrangler secret put DATABASE_URL
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put SERVER_API_KEY
npx wrangler secret put AUTH_SECRET
```

- **صفحة الإدارة:** افتح `https://ai-agent-server.<حسابك>.workers.dev/admin` وسجّل الدخول بحساب التطبيق نفسه (البريد وكلمة المرور) لعرض حالة السيرفر والمزودين وإحصائيات الحسابات والمزامنة (دون كلمات مرور أو بيانات مزامنة)؛ الدخول للمشرفين فقط ممن بريدهم ضمن متغير `ADMIN_EMAILS` (قائمة بفواصل، وافتراضيه `baligh212@gmail.com` إن غاب)، ويوجد خيار ثانوي للدخول بمفتاح السيرفر `SERVER_API_KEY`. يُحفظ توكن الجلسة/المفتاح في جلسة المتصفح فقط (sessionStorage).

## حدود الخطة المجانية

- **100,000 طلب/يوم** للـWorkers، وحد CPU ‏**10ms** لكل طلب (كافٍ هنا: العمل كله انتظار شبكة، وتجزئة كلمة المرور PBKDF2 بـ10,000 تكرار مصممة لهذا الحد).
- لا نوم عند الخمول: أول طلب يرد فوراً، بعكس Render/Koyeb المجانيين.
- قاعدة Neon المجانية: 1GB و100 ساعة حوسبة/شهر، وتنام بعد 5 دقائق خمول وتستيقظ عند أول استعلام، فأول طلب حساب/مزامنة بعد خمول قد يتأخر ثوانيَ قليلة.
- وضع فريق الوكلاء يشغّل الوكلاء بالتتابع داخل طلب واحد؛ إن طالت ردود المزود جداً قد يقترب الطلب من مهلة المتصفح/التطبيق، وهذا قائم في سيرفر Node أيضاً.

## فروق عن سيرفر Node

- التخزين Neon فقط: غياب `DATABASE_URL` يجعل نقاط الحساب/المزامنة تعيد 503 (و`/health` يعرض `"storage":"none"`)، مع بقاء `/chat` و`/team` عاملة. لا ملف JSON هنا.
- كلمات المرور بـPBKDF2-SHA256 (10,000 تكرار، يُخزَّن العدد مع الملح) بدل scrypt؛ حسابات أُنشئت بسيرفر Node لا يمكن تسجيل دخولها هنا، والعكس صحيح.
- حد معدل الطلبات تقريبي بذاكرة الـisolate (لا يتشارك بين الـisolates).
- Ollama المحلي لا يعمل من Workers إلا عبر عنوان عام (`OLLAMA_BASE_URL` لنفق مثلاً).
- بقية السلوك مطابق: نفس النقاط والردود والأخطاء وCORS، ونفس صيغة توكن الجلسة (HS256، 30 يوماً)، ونفس قائمة المزامنة البيضاء التي تجرّد المفاتيح.


## ميزات v1.4.0

- `POST /chat` يقبل `attachments` (حتى 4 صور base64، نحو 2MB للصورة) للمزودين الداعمين للرؤية (Gemini وClaude وOpenAI وOpenRouter وxAI)، و`webSearch:true` لبحث الويب الحي مع Gemini (يعيد `sources`)، و`generation:{temperature,maxTokens}`.
- `POST /image` — `{prompt, model?}` توليد صورة بنموذج Gemini للصور (`GEMINI_IMAGE_MODEL`، افتراضي `gemini-2.5-flash-image`) ويعيد `{image:{mimeType,data}, text}`. محمي بمفتاح السيرفر.
- `POST /fetch-url` — `{url}` قراءة رابط عام واستخراج نصه مع حماية SSRF (http/https فقط، رفض العناوين الخاصة/المحلية، حد 1MB ومهلة 15 ثانية). محمي بمفتاح السيرفر.
- `POST /connector/call` — تنفيذ طلب موصلات التطبيق (GitHub وNotion وTelegram وWebhooks والطقس وREST وMeta وGoogle وMicrosoft) عبر https فقط مع حماية SSRF صارمة وقصّ الرد. بيانات اعتماد الموصلات تصل من التطبيق في كل طلب ولا تُحفظ على السيرفر ولا تُسجَّل. محمي بمفتاح السيرفر.
