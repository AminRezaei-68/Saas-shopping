# مدل داده، جداسازی، مجوز، مدیا و موجودی
## روابط داده
~~~mermaid
erDiagram
  TENANT ||--o{ STORE : owns
  TENANT ||--o{ MEMBERSHIP : grants
  IDENTITY ||--o{ MEMBERSHIP : participates
  STORE ||--o{ STORE_DOMAIN : verifies
  STORE ||--o{ THEME_REVISION : publishes
  TENANT ||--o{ SELLER_DOCUMENT : submits
  TENANT ||--o{ AGREEMENT_ACCEPTANCE : accepts
  AGREEMENT_VERSION ||--o{ AGREEMENT_ACCEPTANCE : snapshots
  STORE ||--o{ CUSTOMER_PROFILE : scopes
  MASTER_PRODUCT o|--o{ OFFER : matches
  STORE ||--o{ OFFER : lists
  OFFER ||--|{ SKU : varies
  SKU ||--o{ STOCK_MOVEMENT : records
  SKU ||--o{ STOCK_RESERVATION : reserves
  STORE ||--o{ ORDER : receives
  CUSTOMER_PROFILE o|--o{ ORDER : owns
  ORDER ||--|{ ORDER_LINE : snapshots
  ORDER ||--o{ PAYMENT_ATTEMPT : uses
  GATEWAY_CONFIGURATION ||--o{ PAYMENT_ATTEMPT : versions
  PAYMENT_ATTEMPT ||--o{ FINANCIAL_EVENT : records
  ORDER ||--o{ RETURN_CASE : reviews
  ORDER ||--o{ FULFILLMENT : ships
  ORDER ||--o| INSTALLMENT_CONTRACT : finances
  INSTALLMENT_CONTRACT ||--|{ DUE_INSTALLMENT : schedules
  DUE_INSTALLMENT ||--o{ ALLOCATION : applies
  MEDIA_BLOB ||--o{ TENANT_MEDIA_REFERENCE : referenced
  TENANT ||--o{ SUBSCRIPTION : holds
~~~
جداول تکمیلی: category/attribute/brand (مدیریت سراسری)، collection و requested_category (مختص فروشگاه)، supplier/purchase_order، gateway_config_version/secret_ref، inventory_balance، support_case/compliance_case، append-only audit_event و outbox و inbox dedupe. هر شیء خصوصی tenant_id NOT NULL و در صورت store-level، FK ترکیبی (tenant_id, store_id)، و SKU/offer/order FK ترکیبی برای جلوگیری از رابطهٔ دورزننده؛ ترتیب ایندکس برای tenant، سپس store و فیلترهای تاریخ. ایجاد timestamp UTC با timestamptz و اختلاف قیمت/هزینه با bigint. کلید یکتای slug در tenant؛ host canonical سراسری. صف outbox نقش مستقل بدون مجوز خواندن جداول حساس؛ read model tenant-aware و بازسازی‌پذیر. Entityها immutable هنگام تثبیت سفارش: توصیف کالا/وضعیت/گارانتی، قیمت، هزینه، کارمزد، تخفیف، مالیات، حمل، شرایط؛ اصلاح مالی از رویداد جبرانی نه تغییر تاریخچه. بکاپ شامل DB، blobs و نقشهٔ نسخهٔ اسرار قابل بازیابی، با کلید جدا.

## Tenancy و جریان اعتماد
tenant = کسب‌وکار فروشنده؛ store موجودیت فرزند؛ شناسهٔ مشتری در MVP **مختص store** و scope در cookie و مجوز؛ گزینهٔ حساب مشترک پلتفرمی در آینده فقط با opt-in و profile جدا. عضویت فروشنده در یک/چند store، نه session مشترک بین مشتریان فروشگاه‌های مختلف. Header یا body tenant تعیین‌کننده نیست: store از host/path شناخته‌شده + عضویت session؛ query در تراکنش کوتاه و context تراکنشی (نه persistent pool). RLS enforce روی جداول scoped، هم USING هم WITH CHECK، نقش runtime غیرمالک بدون BYPASSRLS، deny هنگام tenant نامعلوم، `FORCE ROW LEVEL SECURITY` جایی که لازم؛ مهاجرت/بکاپ نقش و مسیر جدا. تست با نقش واقعی runtime و pool، نه مالک DB. دسترسی cross-tenant عملیات با مسیر use case محدود، دلیل، شناسهٔ actor/target و حذف PII؛ اتصال عمومی اپراتور به superuser ممنوع. ریسک side channel قید یکتا با keys مختص tenant و خطای یکسان. [مستند RLS](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) و [OWASP Multi-tenant](https://cheatsheetseries.owasp.org/cheatsheets/Multi_Tenant_Security_Cheat_Sheet.html).

| نقش | نمونهٔ مجوز | ممنوع |
|---|---|---|
| Super Admin / Platform Administrator | ادارهٔ پلتفرم یا مدیریت فروشنده طبق permission؛ اقدام حساس با MFA و audit | رمز و کلید خام، اسناد خصوصی خارج از هدف مصوب |
| Finance / Compliance Admin | Finance: تطبیق و ledger؛ Compliance: احراز، پرونده، تعلیق | Finance: مدارک KYC؛ Compliance: تغییر یا بازپرداخت وجه |
| Support / Catalog / Technical Admin | Support: پرونده و پشتیبانی حسابرسی‌شده؛ Catalog: دسته/brand و moderation؛ Technical: سلامت سرویس | دادهٔ مالی یا KYC خارج از وظیفه، دسترسی مستقیم به اسرار تولید |
| Store Owner / Manager | تنظیمات و مدیریت staff طبق delegation، درگاه با step-up برای Owner | scope بیرونی و دادن اختیار فراتر از خود |
| Sales / Inventory / Accountant | فروش و سفارش؛ موجودی و تامین؛ گزارش و ledger به‌ترتیب | تغییر tenant، دسترسی اسناد KYC، تغییر درگاه |
| Store Support / Content | تیکت و حداقل داده سفارش؛ محتوا و پیش‌نمایش | دادهٔ کارت/کلید، پرداخت و تسویه |
| Customer / Guest | حساب و سفارش خود؛ مهمان با توکن کوتاه‌عمر خاص سفارش | خواندن با شماره سفارش تنها یا جابه‌جایی فروشگاه |
 
Impersonation فقط مجوز مستقل + MFA + دلیل/تیکت، زمان محدود، banner ثابت، تاریخچه actor و subject؛ نه تغییر رمز، MFA، نقش، اطلاعات بانکی یا refund. شروع/پایان ثبت و ترجیح MVP استفاده از read-only support view تا کنترل کامل ساخته شود. جلسه server-side قابل ابطال، hash رمز توسط کتابخانه معتبر، OTP کوتاه‌عمر با حد session/user/channel، CSRF و cookie امن، CSP و منع HTML ناامن، پارامتری‌کردن DB، مجوز export بر سطح query و خروجی، اسکن dependency و فهرست مجوز. برای صف، cache، export، URL مدیا و media CDN تست جداسازی ویژه. [ASVS](https://owasp.org/www-project-application-security-verification-standard/).

### توقف نشستِ حساب غیرفعال (محلی)
غیرفعال‌کردن هویت، همهٔ نشست‌های پیشین همان حساب را در همان تراکنش باطل می‌کند؛ دوباره فعال‌کردن حساب آن نشست‌ها را برنمی‌گرداند. ورود هم‌زمان تا نتیجهٔ تغییر حساب صبر می‌کند و برای حساب غیرفعال نشستی صادر نمی‌شود. آزمون فقط با حساب‌های ساختگی انجام شد؛ هیچ مسیر جدیدی برای غیرفعال‌کردن حساب در پنل، بازیابی رمز، یا دسترسی به نشست‌های کاربران دیگر ایجاد نشده است.

## مدیا
قرنطینه → محدودیت اندازه/ابعاد و تشخیص نوع واقعی → اسکن و پردازش در worker محدود → حذف EXIF → SHA-256 روی بایت canonical با تعریف نسخهٔ transform؛ scope محصول از KYC جدا. تنها محصول عمومی امکان dedup سراسری از پشت service دارد؛ DB UNIQUE(blob_kind, hash, transform_version) و انتشار اتمیک فایل/نام، reference یکتای tenant/store و quota بر حسب اندازهٔ منطقی نه پاسخ hit. هیچ API جست‌وجو بر hash، فرق پاسخ/هزینه به کاربر یا URL خام KYC. بعد از unlink رابطه، recheck مراجع زیر lock و grace period قبل delete؛ tombstone و GC مقاوم به upload همزمان و worker قطع‌شده. فایل خصوصی KYC بدون dedup سراسری، signed URL کوتاه‌عمر پس از مجوز، عدم CDN/caching، کدگذاری در حالت ذخیره، محدودیت export، retention مصوب. قرارداد `put/open/delete` و migration backfill/reconcile + rollback، بدون تغییر منطق محصول. Perceptual hash فقط برای پیشنهاد انسانی، نه حذف خودکار.
 
## موجودی و سفارش
~~~mermaid
stateDiagram-v2
  [*] --> Held: reserve inside transaction
  Held --> Consumed: confirmed payment / order acceptance
  Held --> Released: cancel or expire safely
  Released --> Reconcile: late provider confirmation
  Consumed --> InspectedReturn: after return approval and physical receipt
~~~
available = on_hand_sellable − active_reserved؛ بلوکه/آسیب‌دیده جدا؛ اجناس در راه در available نیست. رزرو با قفل ردیف مرتب SKUها یا UPDATE شرطی؛ افزودن حرکت + رزرو در تراکنش، کلید یکتای سفارش/عملیات، release worker تکرارپذیر. پرداخت دیررس بدون موجودی: صف انسانی برای بازپرداخت/ارسال مجدد، نه oversell. ثبت مرجوعی هرگز موجودی را زیاد نمی‌کند؛ بعد از دریافت/بازرسی qty saleable یا damaged به movement اضافه شود. مدیریت CSV/XLSX با preview، خطای ردیفی، محدودیت حجم و escaping فرمول در export؛ حذف کالا روی تاریخچه اثر نگذارد. منبع بهای تمام‌شده MVP snapshot ثابت/میانگین مصوب؛ FIFO و چندانبار extension. پیشنهاد سفارش = سرعت فروش × lead time + safety stock − available − expected inbound؛ کف صفر و ناقص بودن داده برچسب جدا. PO، تامین‌کننده و incoming پس از هسته موجودی.
