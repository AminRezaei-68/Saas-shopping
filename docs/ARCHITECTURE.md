# معماری، API، دامنه‌ها و قالب
## معماری پیشنهادی
~~~mermaid
flowchart TB
  U[مشتری، فروشنده، اپراتور] --> E[Edge TLS و کنترل Host]
  E --> W[Next.js: storefront، staff، operator]
  E --> C[Callback پردازنده پرداخت]
  W --> A[NestJS: هسته ماژولار]
  C --> A
  A --> P[(PostgreSQL: تراکنش، RLS، Outbox)]
  A --> M[(Media: local/S3 + مخزن خصوصی جدا)]
  A --> X[Worker همان codebase]
  X --> P
  X --> G[Adapters: PSP، SMS، ارسال، گزارش]
  X --> M
~~~
نام‌فضای monorepo پیشنهادی: apps/web، apps/api، apps/worker، packages/contracts و packages/ui، infra و docs. TypeScript strict؛ UI صفحه‌های فارسی با Next و Tailwind/shadcn پس از بررسی دسترس‌پذیری، NestJS برای domain modules؛ PostgreSQL نسخهٔ پشتیبانی‌شده در زمان P1، Prisma برای CRUD پس از spike که transaction-scoped context را روی اتصال ثابت با RLS ثابت کند؛ SQL migrations صریح برای RLS، قیدها و مسیر رزرو و در صورت شکست spike استفاده از لایهٔ SQL typed. Redis/BullMQ در MVP اجباری نیست: outbox روی PostgreSQL و worker با lease، بودجه تلاش، خطای نهایی و ثبت تکرار. Redis صرفاً در صورت اثبات اشباع؛ ledger، رزرو و checkout هرگز وابسته به cache. جست‌وجو شروع با نرمال‌سازی فارسی و PG trigram/FTS در scope؛ کیفیت relevance با واژه‌نامهٔ فارسی اندازه‌گیری؛ Meilisearch فقط اگر کیفیت یا p95 با Postgres به هدف نرسید. Sharp/libvips در worker محدود؛ local persistent volume روی میزبان واحد، S3-compatible برای چند replica. Nginx یا Traefik با TLS خودکار؛ انتخاب بر اساس دامنه/health. Docker Compose برای local و staging، GitHub Actions یا runner داخلی قابل جایگزینی، OpenAPI، Vitest و Playwright، OpenTelemetry بدون دادهٔ هویتی.

## وابستگی‌های ماژول
~~~mermaid
flowchart LR
  IAM[Identity & Tenancy] --> Seller
  Seller --> Store
  Store --> Theme
  Store --> Catalog
  Catalog --> Offers
  Offers --> Media
  Offers --> Inventory
  Inventory --> Orders
  Customer --> Orders
  Promotions --> Orders
  Shipping --> Orders
  Orders --> Payments
  Orders --> Installments
  Payments --> Ledger
  Installments --> Ledger
  Ledger --> Analytics
  Orders --> Outbox
  Payments --> Outbox
  Outbox --> Notifications
  Seller --> Compliance
  Seller --> Billing
  Compliance --> Administration
  Analytics --> Administration
~~~
جهت پیکان یعنی «پیش‌نیاز قابلیت» نه مجوز import دوطرفه؛ domain یک ماژول از جدول ماژول دیگر مستقیم نمی‌نویسد. پرداخت به فرمان Checkout و رویدادهای برگشتی ledger وابسته است، نه به UI. عملیات سفارش، انبار، مالی، notification و audit با event version، event_id و مسیر retry جدا. مرزهای extension: provider ports نسخه‌دار برای PSP/SMS/ارسال، exports برای حسابداری و مالیات، event/schema registry برای webhooks، read model برای تحلیل یا AI؛ بدون اجرای plugin فروشنده روی پردازش اصلی.

## قرارداد REST اولیه
| مسیر نمونه | هویت درخواست و قرارداد |
|---|---|
| GET /v1/public/products/{slug} | store از resolver قابل اعتماد، فقط محتوای منتشر، ETag و cache key فروشگاه/زبان/نسخه |
| POST /v1/seller/onboarding؛ POST /v1/seller/agreements/{version}/accept | مالک احراز‌شده؛ ثبت پذیرش append-only؛ کنترل نسخه و تکرار |
| GET/POST /v1/staff/offers؛ PUT /v1/staff/offers/{id} | عضویت نقش در store؛ شناسهٔ خارجی ۴۰۴؛ If-Match/نسخه برای جلوگیری از overwrite |
| POST /v1/checkout/quote؛ POST /v1/orders | scope همان فروشگاه؛ محاسبه سمت سرور؛ درخواست ایجاد با Idempotency-Key و fingerprint، اختلاف payload با کلید قبلی ۴۰۹ |
| POST /v1/orders/{id}/payment-attempts | مالک سفارش/سشن مهمان؛ وضعیت تلاش قبلی و snapshot مبلغ/درگاه |
| GET/POST /v1/callbacks/payments/{provider}/{ref} | هیچ پارامتر بازگشت قابل اعتماد نیست؛ lookup محدود، راستی‌آزمایی سرور به سرور و پایان قطعی/نامعلوم |
| POST /v1/staff/installment-applications/{id}/decision | permission تصمیم، نسخه طرح و مدارک لازم، ردپای حسابرسی |
| GET /v1/staff/reports/...؛ GET /v1/ops/sellers/{id}/summary | فروشنده scope خصوصی؛ اپراتور purpose، دستهٔ فیلد مجاز و audit |
| POST /v1/ops/stores/{id}/suspension | مدیر با MFA و دلیل؛ idempotent، no queue drop |
 
خروجی قرارداد: `{code,message,fieldErrors,requestId}` برای خطا؛ cursor پایدار و محدود؛ timestamps استاندارد UTC و پول رشتهٔ صحیح IRR. خطای معتبر ورودی ۴۲۲، تضاد تجاری ۴۰۹، نبود اختیار به‌صورت ۴۰۳ یا ۴۰۴ طبق افشای مجاز، timeout درگاه غیرقطعی. قرارداد OpenAPI واقعی در P1؛ مستند امروز طراحی است.

## دامنه و پوسته
Host ناشناخته fail-closed؛ resolver فقط جدول domain تأییدشده/مسیر استاندارد، headerهای proxy فقط از edge معتبر، شیوهٔ canonical با ۳۰۱ برای دامنهٔ معتبر همان store؛ callback روی دامنهٔ پلتفرم **فقط اگر PSP کتبی بپذیرد**، وگرنه مسیر تأییدشدهٔ مختص پذیرنده. ابتدا /shop/{slug} برای کاتالوگ؛ احراز scoped با hostهای جدا یا cookie با نام/مسیر صحیح و کنترل tenant سمت سرور. Cookie session عمومی روی wildcard دامنه ممنوع. دامنهٔ سفارشی: TXT challenge یک‌بارمصرف → DNS مقصد → گواهی → بازآزمایی ownership → انتشار/تعلیق در شکست؛ نرخ صدور و hostname uniqueness. Sitemap/robots/meta و canonical مختص store؛ پیش‌نمایش noindex و فاقد cache مشترک.

سه پوستهٔ پیشنهادی فارسی: عمومی، الکترونیکِ مشخصات‌محور، مینیمال/پوشاک. نسخهٔ theme manifest با sections و props allowlist و schema، assets مجاز، نسخه جداگانهٔ تنظیمات فروشگاه؛ تنظیم لوگو، فاوآیکن، فونت، رنگ، بنر، ترتیب بخش، دسته/کالای برجسته، منو، فوتر، لینک اجتماعی، صفحه تماس/درباره/سیاست‌ها. نسخهٔ draft و publish جدا و rollback فقط با عوض‌شدن pointer؛ migration بر روی copy با گزارش از دست‌رفتن prop؛ مدل کالا خارج از پوسته. Render template-only، بدون JS یا HTML خام فروشنده؛ rich text محدود و sanitize. پوستهٔ غیرفعال وارد نصب تازه نشود و مسیر migration امن برای فروشگاه فعال داشته باشد.

## پورت نسخهٔ ۱ برای تحویل و ارسال

مسیر HTTP مستقیماً به حامل وابسته نیست. در حالت فعالِ Checkout محلی، تنها پیاده‌سازی موجود `local-simulation` است؛ بدون این حالت، مسیرهای استعلام وزنی، ثبت تمرینی و رهگیری غیرفعال‌اند. هیچ نام حامل، نشانی شبکه یا credential از درخواست پذیرفته نمی‌شود. حمل واقعی و خرید برچسب در نسخهٔ ۱ موجود نیست.

- `quote({shop, items, city})`: استعلام خواندنی و بدون رزرو برای تعرفهٔ وزنی موجود. نتیجه مبلغ صحیح ریالی و، در صورت تنظیم، بازهٔ اختیاری تحویل دارد. تحویل حضوری و تعرفهٔ ثابت همچنان از تنظیمات همان فروشگاه خوانده می‌شوند؛ نرخ ناموجود صفر نیست.
- `recordFulfillment({scope, orderId, expectedStep})`: فقط مرحلهٔ آزمایشی سفارش ثبت‌شده، با قلمرو فروشگاه و نقشِ به‌دست‌آمده از ورود کارمند. تکرار مرحله اثر دوم ندارد و هرگز ایجاد مرسوله، پرداخت، کسر موجودی فیزیکی یا فراخوانی حامل نیست.
- `track({shop, guest, orderId})`: وضعیت خواندنی فقط برای مهمان صاحب سفارش؛ روش و مرحلهٔ تحویل حضوری مجزا هستند. شمارهٔ DEMO راه دسترسی، شناسهٔ حمل واقعی یا تأیید پرداخت نیست.

سازگاری رابط HTTP و سیاست‌های دسترسی PostgreSQL حفظ شده‌اند. برای یک حامل واقعی، قرارداد مستقل سفارش و تکمیل پرداخت، بررسی دسترسی تجاری و API رسمی، نگهداری مجوزهای هر فروشنده، جداسازی محیط آزمایشی و واقعی، محدودیت زمان پاسخ، تطبیق عملیات نامعین و مجوز انتشار قبل از فعال‌سازی لازم‌اند.
