# پرداخت نقدی و اقساط
**پیشنهاد:** مالکِ درگاه، فروشنده است؛ پول خرید تحت اختیار پلتفرم قرار نگیرد. گزارش verify معادل گزارش تسویه نیست. ثبت‌نام، اجرای sandbox واقعی و همخوانی مدل هر PSP با دامنه و حساب تسویهٔ هر فروشنده باید جداگانه تأیید شود. تعویض درگاه جای وضعیت نامعلوم را نمی‌گیرد.
 
## ماتریس PSP (هیچ حساب یا API زنده آزمایش نشده)
«باز» یعنی نامشخص؛ نبود قابلیت نتیجه نمی‌شود. اطلاعات کارمزد و شرایط تجاری باید با قرارداد نسخه‌دار تأیید شود.
 
| ارائه‌دهنده / شاهد | اعتبارنامه و onboarding | دامنه / callback / محیط آزمون | واحد / ایجاد / تأیید | استرداد، تطبیق و تسویه | تصمیم چندمستاجری |
|---|---|---|---|---|---|
| زرین‌پال [مستند](https://www.zarinpal.com/docs/) و [SDK](https://github.com/ZarinPal/Zarinpal-Python-Sdk) | merchant ID در نمونه‌های سازنده؛ اطلاعات تکمیلی و شروط پذیرش باز | callback در الگوی SDK؛ ثبت دامنه و دسترسی sandbox برای مدل ما باز | روال request/verify در نمونهٔ سازنده؛ واحد دقیق و حدود برای نسخه/قرارداد باز | قرارداد refund، استعلام، گزارش تسویه و مقصد هر merchant باز | اولویت مشروط؛ تأیید فروشندهٔ مستقل، callback و محدودیت تجاری پیش از کد live |
| زیبال [معرفی رسمی](https://help.zibal.ir/article/how-get-and-set-up-online-payment-gateway/) و [API](https://help.zibal.ir/ipg/) | حساب پذیرنده، سایت، اطلاعات مالیاتی، شبا و تنظیم IP طبق راهنما؛ فیلد API باید با مرجع نسخه‌دار تثبیت شود | راهنما انطباق دامنه callback و referer را می‌خواهد؛ sandbox باز | صفحه API در این بررسی schema را قابل خواندن نکرد؛ واحد، request/verify فنی باز | سایت خدمات استرداد/تسویه را عرضه می‌کند؛ entitlement، گزارش تطبیق، SLA و تسویه مستقیم این قرارداد باز | اولویت مشروط؛ callback سراسری برای زیبال پیش‌فرض نباشد |
| آیدی‌پی [نمونه‌های سازنده](https://github.com/idpay) | API Key در نمونهٔ افزونه؛ مدارک تجاری باز | callback و حالت sandbox در نمونه‌های رسمی؛ محدودیت host/IP و فعال‌بودن فعلی باز | create/verify/inquiry در نمونهٔ توسعه‌دهنده؛ واحد را با نسخه جاری الزام کن | inquiry در نمونه؛ refund، reconciliation تسویه و مقصد باز | جایگزین تحقیقاتی؛ نه آماده production |
| پی‌پینگ [درگاه](https://payping.ir/) و [API](https://docs.payping.ir/) | onboarding تجاری و نوع token دقیق باز | پورتال API باز شد اما محتوا قابل استخراج نبود؛ host/callback/sandbox باز | واحد و جریان تأیید باز | refund، تطبیق، تسویه و SLA باز | در صف تحقیق؛ نه پیاده‌سازی اول |
| به‌پرداخت ملت [وب‌سایت](https://www.behpardakht.com/) | قرارداد پذیرنده و نوع فیلدها باید دریافت شود | باز | باز | باز | نسخهٔ رسمی قرارداد/API دسترسی نداشت؛ پیش‌فرض single-key رد |
| پرداخت الکترونیک سامان [وب‌سایت](https://www.sep.ir/) | سرویس درگاه معرفی شده؛ فیلد/پذیرش باز | باز | باز | باز | فقط نامزد PSP مستقیم؛ نیاز به قرارداد و درگاه آزمایشی |
| پرداخت الکترونیک سداد [وب‌سایت](https://sadadpsp.ir/) | باز | باز | باز | باز | منبع فنی رسمی در دسترس نبود؛ مستقیم‌بودن تسویه برای مدل ما تأیید نشده |
| نکست‌پی، معیار فنی [مستند](https://nextpay.org/nx/docs) | api_key و حساب پذیرنده؛ پذیرش فروشندهٔ چندمستاجری باز | callback مستند؛ محدودیت‌ها و sandbox باز | مستند default تومان و فیلد IRR/IRT؛ create/verify مستند | لغو/استعلام/خدمات تسویه مستند؛ قرارداد، منشأ وجه و سازگاری چندفروشگاهی باز | نشان می‌دهد واحد و قابلیت‌ها را نمی‌توان بین PSPها یکسان فرض کرد |
 
قبل از انتخاب نهایی: تیم تجاری/حقوقی با مجوز مالک باید از ارائه‌دهنده مرجع نسخه‌دار، شناسه و واحد استاندارد، پذیرش path/subdomain و callback، دامنه و IP، توان استرداد کامل/جزئی و limits، فایل تطبیق و API status، مقصد تسویه و شرایط انطباق را بگیرد؛ سپس replay، race، پاسخ timeout و runbook تطبیق با دو merchant مستقل. اگر مستندات فیلد/واحد روشن نیست آداپتور فعال نشود. عدم تماس با شرکت‌ها در این فاز.

## قرارداد adapter و اتصال فروشنده
`capabilities(), configSchema(), validateConfiguration(), createPayment(), parseCallback(), verifyPayment(), fetchStatus(), refund(), reconcile()`؛ optional operation با `unsupported`، نه موفقیت ساختگی. قرارداد amount شامل currency داخلی، provider unit و merchantRef، expectedAmount، attemptId، redirectAllowlist و credentialVersion. ورودی‌ها validate type/range؛ تمام secrets write-only و reference به vault، KMS/storage با کتابخانه‌های استاندارد. دریافت رمز در frontend تنها فرم ورودی به backend روی TLS، هرگز return/log/export نشود؛ مشتری یا admin مقدار را نمی‌بیند. Secret rotation نسخه را برای attemptهای قبلی تا پایان reconciliation در دسترس کنترل‌شده حفظ کند؛ credential آزمون/تولید در namespace جدا. callback URL از host resolver نه input مستقیم فروشنده؛ network allowlist و timeout، خطاهای transient/permanent/unknown جدا.
 
فروشنده: انتخاب ارائه‌دهنده → فرم پویا فقط فیلد لازم و متن فارسی برای ثبت دامنه/پذیرنده → ذخیرهٔ پیش‌نویس → اعتبارسنجی/آزمون طبق capability → تأیید admin/policy → فعال → انتخاب پیش‌فرض/اولویت. UI حالت «نیازمند اقدام/اعتبارسنجی ممکن نیست/خراب/غیرفعال» را مستقل نمایش دهد. با خاموشی جهانی ایجاد تلاش جدید متوقف، verify/refund/reconcile برای تلاش قدیمی طبق سیاست باقی بماند.

~~~mermaid
sequenceDiagram
  participant B as Buyer
  participant A as API
  participant D as DB
  participant P as PSP
  B->>A: checkout + idempotency key
  A->>D: quote snapshot + reservation + attempt
  A->>P: initiate for seller merchant
  P-->>B: hosted payment
  B->>A: redirect callback (untrusted result)
  A->>P: verify/status using stored attempt config
  A->>D: atomically persist event + order + outbox
  A-->>B: confirmed, pending reconciliation, or failed
~~~
قید یکتا برای ledger provider transaction + merchant configuration؛ تکرار callback یا retry یک دریافت ثبت کند. تغییر PSP تنها بعد از عدم کسر قطعی/انقضای قابل استعلام؛ «شبکه نامعلوم» مسدودکنندهٔ پرداخت دوم، با reconcile صفِ تاریخ‌دار و رسید وضعیت برای خریدار. verify صحت merchant، provider reference، amount/unit و contract version؛ audit بدون داده کارت. Refund با سقف مبلغ وصول‌شده منهای refund قبلی و تطبیق PSP، partial نیازمند capability و approval؛ ثبت refund موفق فقط پس از شواهد، بدون تغییر مالی دستی بی‌مدرک.

## ماشین اقساط
~~~mermaid
stateDiagram-v2
  [*] --> Submitted
  Submitted --> ManualReview
  ManualReview --> Rejected
  ManualReview --> Approved
  Approved --> Accepted: versioned terms
  Accepted --> DownPaymentPending
  DownPaymentPending --> Active: verified or zero by policy
  Active --> Delinquent: due date exceeded
  Delinquent --> Active: arrears cleared
  Active --> Settled: outstanding = 0
  Delinquent --> Settled: permitted settlement
~~~
Plan version immutable شامل فروشگاه/کالا/گروه، پایهٔ نقدی، مبلغ اقساط، پیش‌پرداخت، دوره، شروط تضمین/مدارک، اقامت، حدود، مسیر review و تسویه زودهنگام. برای MVP فقط مدل مبلغ ثابت و تامین فروشنده پس از حقوقی؛ نه اعتبارسنجی خودکار، نرخ جریمه یا تأمین مالی پلتفرم. مبلغ اقساط به‌صورت integer ریال: total − down تقسیم بر N؛ باقیمانده در قسط آخر بر اساس قاعده versioned؛ اگر کف مبلغ یا مضرب لازم PSP نقض می‌شود طرح رد شود. بستن سررسید با قانون تاریخ جلالی و day-clamp انتهای ماه، محاسبه و ثبت UTC؛ تعطیلی، grace و سود/تخفیف تسویه باز و مصوب. مبلغ ۱۰٬۰۰۰ ریال، پیش ۲٬۰۰۰ و ۳ قسط: ۲٬۶۶۶، ۲٬۶۶۶، ۲٬۶۶۸ ریال؛ این مثال محاسباتی است و برای PSP تومانی غیرقابل ارسال بدون طرح سازگار است.

قرارداد نسخه‌دار snapshot شرایط نمایش‌داده‌شده (قیمت نقدی، کل اقساط، فاصله، مبلغ هر قسط، هزینه تأمین مالی، تضمین و شرایط)، ماندهٔ receivable با ledger جدا؛ alloc به قدیمی‌ترین سررسید بر اساس سیاستِ مصوب و قفل قرارداد، منابع پرداخت یکتا، عدم مبلغ منفی/مازاد بدون refund/credit مسیر جدا. گزارش تعهد ≠ وجه وصولی ≠ درآمد حسابداری. یادآوری outbox بدون جزئیات حساس و با idempotency؛ درخواست بازبینی/رد یا نقص مدرک، سابقه مشتری و بررسی دریافت مدارک خصوصی. صیادی، سفته، ضامن، هزینه مجاز تأمین مالی و سیاست نکول تا نظر متخصص و تعیین workflow مستند غیرفعال.

## تمرین آفلاین ایجاد و تأیید پرداخت
`payment-exercise` فقط برای آزمون محلی است، در مسیر HTTP/ویترین یا دفتر مالی وارد نشده و حساب پذیرنده، نشانی پرداخت، پایگاه داده یا اتصال بیرونی ندارد. هر تلاش به فروشگاه، سفارش، مبلغ ریالی، واحد ارائه‌دهندهٔ نمونه و مهلت همان رزرو بسته است. تکرار همان کلید، نتیجهٔ موجود را برمی‌گرداند؛ مسیر دوم برای همین سفارش، حتی پس از رد شدن، در این تمرین باز نیست. تأیید از تابع شواهد ساختگیِ آزمون می‌آید، نه از ادعای مرورگر. مبلغ یا واحد ناسازگار، پذیرندهٔ متفاوت، پاسخ نامشخص و تأیید پس از مهلت رزرو در انتظار بررسی می‌مانند. گزارش تأیید آزمایشی همیشه `moneyReceived: false` دارد. این منطق in-memory است؛ پایداری، احراز واقعیِ پاسخ و تطبیق مبالغ دریافت‌شده خارج از این قدم‌اند.

نسخهٔ پایدار تمرین، نتیجه را در جدول جداگانه با محدودیت مالک/مدیر همان فروشگاه ثبت می‌کند. مبلغ کل از اسنپ‌شات ثابت کالا و تحویل خوانده می‌شود، نه از ورودی مرورگر. پس از انقضا، نتیجهٔ مثبت ساختگی در انتظار بررسی می‌ماند. این خروجی وارد سفارش پرداخت‌شده، موجودی، دفتر فروش، تسویه یا بازپرداخت نمی‌شود و هنوز هیچ مسیر عمومی به آن وصل نیست.
