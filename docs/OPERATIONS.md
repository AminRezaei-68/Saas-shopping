# عملیات، آزمون و زیرساخت
## توپولوژی محیط
~~~mermaid
flowchart LR
  DNS[DNS و TLS] --> Edge[Reverse Proxy]
  Edge --> App[Web/API بدون state]
  App --> PG[(PostgreSQL خصوصی)]
  App --> Blob[(Object Store یا Volume پایدار)]
  PG --> Worker[Worker با lease]
  Worker --> Providers[PSP / SMS / Shipping مجاز]
  PG --> Backup[نسخهٔ پشتیبان خارج از خوشه]
  Blob --> Backup
  App --> Obs[Metrics / Logs / Traces]
~~~
- **لوکال:** Docker Compose پس از approval، PostgreSQL و worker، volume پایدار، loopback-only و قیمت/کاربران fixture با برچسب. کلیدها در `.env.example` فقط نام، نه مقدار، dependency lock و registry mirror قابل استفاده و رجیستری داخلی immutable با بررسی digest؛ بدون تماس خارجی پیش‌فرض. نصب یا اجرا در P0 انجام نمی‌شود.
- **Staging مستقل:** داده‌ٔ ساختگی، credential و domain غیرproduction، sandbox داخلی و provider واقعی فقط پس از اجازه؛ مدرک callback، صف fail/lease، SMS با دریافت‌کننده آزمایشِ مجاز و مسیر ارسال دستی در fallback. حامل‌های پست، تیپاکس و پیک فقط نامزد؛ دسترسی API/تعرفه/قرارداد هنوز تأیید نشده. ابتدا pickup/ارسال توسط فروشنده با rule نسخه‌دار استان/شهر/وزن/ارزش، تخمین تحویل و رهگیری؛ آداپتور quote/label/tracking در آینده.
- **پایلوت:** health/readiness جدا؛ وابستگی PSP کند raw checkout را نخواباند؛ timeout و circuit breaker با نمایش «در انتظار تطبیق»، job ناموفق alert. بررسی DNS، TLS و callback از شبکه مجاز حضوری و خارج از شبکه، قطع SMS/نت بین‌الملل را بدون افشای جزئیات به UI منعکس کن. اعلان‌ها: In-app + SMS بر اساس اختیار، Email replaceable، template نسخه‌دار با وضعیت delivery/failed، حد تلاش و dedupe، ترجیح مشتری، بدون OTP در لاگ؛ push بعداً. هیچ SLA از سایت تبلیغاتی استنباط نشود.
- **Production:** جدا از staging، شبکهٔ خصوصی DB، object/backup با IAM مستقل، رمزگذاری و versioning، کلید backup جدا و خارج از footprint اولیه، سقف هزینه و log retention، on-call و runbook. Signalها: p95، نرخ error، payment uncertain، lag outbox، callback late و backup age. Restore شامل DB، refs فایل و کلید، reconciling payment پس از restore؛ جلوگیری از ارسال دوبارهٔ پیام/پرداخت، PITR برای data recovery. expand/contract SQL migration؛ نسخه app قبل با schema جدید سازگار؛ rollback code first، backfill قابل ازسرگیری، هیچ drop مخرب تا پایان بازهٔ rollback. 
## هزینه و ظرفیت (تومان ماهانه، بدون خرید)
تعرفه نمونه [لیارا](https://liara.ir/pricing/#iaas) در تاریخ ۲۰۲۶-۱۲-۲۰: VM ۴GB/۲ vCPU حدود ۲٫۶۵M، ۸GB/۴ vCPU حدود ۴٫۶M، ۱۶GB/۸ vCPU حدود ۸M، IPv4 اعلامی ۰٫۳M به‌ازای هر IPv4 و ingress نرخ مستقل. ارقام storage/backup/SMS/DB/پشتیبانی که قراردادشان را نداریم **بودجهٔ فرضی** است نه قیمت فروشنده.

| سناریو | فروشنده / session / سفارش ماهانه / تصویر | ترکیب تخمینی | بودجهٔ زیرساخت |
|---|---|---|---|
| Dev محلی | تا ۳ فروشگاه مصنوعی / ۱۰۰ جریان کنترل‌شده / ۱۰۰ سفارش / ۲GB | سیستم فعلی؛ اجرای سبک پروفایل app+DB، بدون SaaS | هزینه افزوده نقدی صفر در صورت ظرفیت؛ RAM واقعی پیش از اجرا اندازه‌گیری |
| پایلوت | ۲۰–۵۰ / ۳۰k / ۲k / ۳۰GB | VM ۸GB با app/DB و backup جدا؛ تک‌گره، نه HA | ۴٫۹M compute+IP، ۲–۷M ذخیره بکاپ، ترافیک و پیامک فرضی؛ مجموع ۶٫۹–۱۱٫۹M |
| رشد | ۳۰۰ / ۳۰۰k / ۲۰k / ۳۰۰GB | دو VM ۸GB اپ + یک ۱۶GB DB، object store و بکاپ | ۱۷٫۵M با سه IPv4 به‌عنوان سقف سناریو، ۸–۲۵M متغیر فرضی؛ ۲۵٫۵–۴۲٫۵M |
| ظرفیت بالا | ۱٬۵۰۰ / ۲M / ۱۰۰k / ۲TB | چهار VM ۸GB + دو VM ۱۶GB DB، object store و ingress/HA | ۳۶٫۲M با شش IPv4، ۳۵–۱۳۰M متغیر فرضی؛ ۷۱٫۲–۱۶۶٫۲M |
 
ساعات انسانی، مالیات، دامنه، کارمزد پرداخت، هزینه پیامک احراز و حقوقی قطعی نیستند. فرمول ظرفیت: ingress×تعرفه + VM×تعداد + GB-month×تعرفه با retention + SMS×تعداد قابل قبض + backup multiplier + عملیات؛ یک هفته الگوی واقعی قبل از خرید اندازه‌گیری شود. هدف پیشنهادی RPO/RTO پایلوت ۱h/۴h پس از تست، رشد ۱۵min/۱h پس از اثبات تمرین؛ تک‌VM ذاتاً HA نیست.

## مجموعهٔ تست‌ها
| مجموعه | سناریوهای حداقل | gate |
|---|---|---|
| AUTH/TEN | membership و لغو، deny by default از runtime role، isolation دو فروشنده/دو فروشگاه، cache/jobs/media/export و session، داده مشاهده‌شده در scope مجاز | P1 |
| ONB/AUDIT | احراز تماس، مدارک KYC و تأیید/رد، نسخه قرارداد و تکرار، suspend و impersonation مجازِ حسابرسی‌شده | P2 |
| CAT/MEDIA/INV | variant، CSV preview+rollback، دو upload همزمان، reference سالم پس از حذف، نوع نامعتبر، آخرین SKU زیر رقابت، expiry و مرجوعی | P3 |
| STORE/UX | پیش‌نمایش/انتشار/rollback پوسته، Host/tenant canonical، RTL دسکتاپ و موبایل، دسترسی keyboard، storefront بدون دادهٔ نمونه جعلی | P4 |
| PAY/CHECKOUT | تبدیل واحد ۱۰برابر، create+verify، callback تکراری، retry/switch در status نامعلوم، late payment، refund جزئی و جلوگیری از oversell | P5 |
| FIN | rounding و مرز تاریخ، schedule frozen، partial، مانده/overdue، تسویه زودهنگام و بازسازی قیود مالی | P6 |
| BI/BILL | snapshot مالی تاریخی، محاسبه metric و coverage، plan limit concurrent، grace و فایل export | P7/P8 |
| RECOVERY | restore DB و blob/keys به محیط جدا، latency/load، rollback، بررسی مجوز و پذیرش کاربر | P9 |

در تمام suites، دو tenant با ایمیل/slug مشابه، دو store در یکی، مشتری مهمان و registered، نقش‌های محدود و اپراتور مجاز. خروجی Playwright روی ۳۶۰/۳۹۰/۱۲۸۰، time-zone fixture، db role واقعی، حذف یا اتصال ندارد مگر fixture؛ تست قرارداد sandbox و فروش واقعی از هم جدا. CI کیفیت شامل lint/typecheck، testهای unit/integration/e2e، dependency/license checks و migration dry-run. معیار پیشنهادی پایلوت: zero critical leak و zero duplicate financial event، p95 جستجو < ۳۰۰ms و API checkout بدون PSP < ۵۰۰ms در بار تعریف‌شده (۲۵ درخواست همزمان برای پایلوت، از قبل اندازه‌گیری نشده)، reconcile تمام تراکنش‌ها با وضعیت قابل توضیح. مالک محصول و مسئول امنیت/عملیات evidence را امضا کنند. تست مستندات P0 هیچ‌یک از این تست‌های اپ را اجرا نمی‌کند.

### نامزدهای پیام کوتاه
[مستند رسمی کاوه‌نگار](https://kavenegar.com/rest.html) برای بررسی قرارداد SMS و تأیید شماره در دسترس بود؛ مرجع فنی اولیه است، نه پذیرش حساب، خط خدماتی، تعرفه یا SLA. [مدیانا](https://mediana.ir/) نامزد دوم؛ schema قابل اتکا و شرایط استفادهٔ OTP هنوز در این بررسی احراز نشد. انتخاب پس از کنترل رسمی توسعه‌دهنده، دسترسی خط خدماتی، وضعیت تحویل، نرخ واقعی و عدم ثبت OTP انجام شود. IPPanel در مرور عمومی این نوبت در دسترس نبود. هیچ اعتبارنامه یا پیامکی ارسال نشده است.

### اشتراک محلیِ فروشنده (P8)
- اپ فقط وضعیت ثبت‌شدهٔ اشتراک را نمایش می‌دهد. نقش `commerce_billing_operator` ورود مستقیم ندارد؛ اپ هم عضو آن نیست. برای تجویز دستی در محیط آزمایش، عامل مجاز PostgreSQL در یک تراکنش `SET LOCAL ROLE commerce_billing_operator` می‌زند. خود این عمل، وصول یا مدرک پرداخت نیست.
- برای تغییر قیمت یا سقف‌ها، یک ردیف با همان `code` و `version` جدید در `commerce.subscription_plan_versions` ثبت می‌شود. دوره‌های قبلی به نسخه و قیمت قبلی ارجاع می‌دهند. دوره و لغو در برنامه تغییر داده یا حذف نمی‌شوند.
- موعدها را در زمان‌سنج `timestamptz` با offset صریح وارد کنید. `starts_at` شامل و `ends_at` غیرشامل است. یک آزمایش بدون مهلت اضافه برای هر فروشنده مجاز است. ثبت پلن بعدی باید بدون همپوشانی با بازهٔ اصلی دوره باشد؛ بازهٔ اصلی تازه از موعد خود جایگزین مهلت تمدید قبلی می‌شود.
- لغو دورهٔ جاری از طریق ثبت یک‌بارهٔ شناسهٔ دوره در `commerce.subscription_cancellations` فقط مهلت اضافهٔ همان دوره را حذف می‌کند. تا موعد اصلی دوره فعال می‌ماند؛ دوره‌هایی که جداگانه برای آینده ثبت شده‌اند خودکار حذف نمی‌شوند. هیچ مسیر قطع فوری خدمات در این برش وجود ندارد.
- پایان یا لغو داده، موجودی یا ویترین را حذف نمی‌کند. سقف‌های محصول/کارمند/فروشگاه/فضا در این برش فقط ذخیره و در خروجی خواندنی‌اند و اعمال نمی‌شوند. صورتحساب، درگاه پرداخت، تمدید و تغییر پلن خودخدمت، و امور مالی خارج از این تحویل‌اند.
