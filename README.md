# فروشگاه‌ساز چندمستاجری ایران
وضعیت: **پیش‌نمایش محلی با دادهٔ آزمایشی**؛ از مرحلهٔ مستندسازی عبور کرده‌ایم. درگاه واقعی، تسویه و عرضهٔ عمومی فعال نیستند.

- [وضعیت فعلی](PROJECT_STATUS.md) · [کارهای باقی‌مانده](docs/COMPLETION_CHECKLIST.md)
- [گزارش پنل فروشنده و اصلاحات رابط](docs/UI_UX_IMPROVEMENTS.md) · [شرایط شروع پایلوت](docs/PILOT_RELEASE_GATES.md)

## اسناد فاز صفر
از [گزارش تصمیم‌گیری فارسی](PHASE_ZERO_REPORT.md) شروع کنید. متن ورودی تغییرنیافته در [BRIEF.txt](BRIEF.txt) نگه‌داری می‌شود.

| سند | محتوا |
|---|---|
| [PRODUCT.md](docs/PRODUCT.md) | Vision، PRD، الزامات بازار ایران، سفر کاربر، RTL و وایرفریم |
| [RESEARCH.md](docs/RESEARCH.md) | رقبا، بررسی موتورهای تجارت، ساخت در برابر خرید، منابع |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | معماری، مرزبندی ماژول‌ها، API، دامنه‌ها و قالب |
| [DATA_SECURITY.md](docs/DATA_SECURITY.md) | طراحی دیتابیس، ERD، tenant، مجوز، امنیت، مدیا و موجودی |
| [PAYMENTS.md](docs/PAYMENTS.md) | مقایسه PSP، adapter، ورود فروشنده، خرید نقدی و موتور اقساط |
| [GOVERNANCE.md](docs/GOVERNANCE.md) | انطباق، قرارداد، صورتحساب SaaS، تحلیل و داشبورد |
| [OPERATIONS.md](docs/OPERATIONS.md) | تست، deploy، برآورد زیرساخت، بازیابی، دروازهٔ عرضه |
| [ROADMAP.md](docs/ROADMAP.md) | فازبندی، backlog شروع، تصمیم‌ها، ریسک‌ها و وضعیت |
| [TRACEABILITY.md](TRACEABILITY.md) | ماتریس بندبه‌بند؛ [نسخه TSV](TRACEABILITY.tsv) |

کلید خواندن: **واقعیت مستند** یعنی فقط ادعای قابل استناد، نه پذیرش عملیاتی؛ **پیشنهاد** هنوز مصوب نیست؛ **فرض** باید اعتبارسنجی شود؛ **باز** نتیجه تأییدشده ندارد. آزمون‌های ماتریس شناسهٔ برنامه‌ریزی‌اند؛ نتیجهٔ اجرا فقط برای کنترل مستندات گزارش می‌شود.

## شاخهٔ پیاده‌سازی محلی
[وضعیت واقعی و گیت‌ها](PROJECT_STATUS.md). پیش‌نیاز Node 22+ و PostgreSQL بومی 16+.
برای تست: `npm ci --ignore-scripts` سپس `npm run test:postgres`. این دستور PostgreSQL جداگانه و موقت روی Unix socket خصوصی می‌سازد و پس از پایان تمیز می‌کند.

- پیشخوان آزمایشی: `/seller`؛ ویترین منتشرشده: `/shop/{slug}`؛ آزمایش مرورگر با Chromium نصب‌شده: `COMMERCE_BROWSER_TEST=1 npm run test:postgres`.
- DB runtime از نقش‌های بازبینی فروشنده و انتشار ویترین جداست. مسیر عمومی، فروشگاه و کالای پیش‌نویس و کسب‌وکار تعلیق‌شده را نمایش نمی‌دهد.

### بالا آوردن پیش‌نمایش
پس از نصب وابستگی‌های lockfile، برای پیش‌نمایش خالی `tools/local-preview.sh`، و برای تست با fixture و دکمهٔ رزرو بدون پرداخت `COMMERCE_PREVIEW_DEMO=1 COMMERCE_ENABLE_LOCAL_CHECKOUT=1 tools/local-preview.sh`. نشانی فقط روی همان دستگاه: http://127.0.0.1:8778/shop/demo-sarv و http://127.0.0.1:8778/seller. حساب آزمایشی فقط در فایل محلیِ با مجوز محدود `.local/preview/demo-login.json` است. این راه‌انداز جایگزین نصب production نیست.

برای اجرای هر دو بررسی مرورگر و بازیابی بدون دست‌زدن به سرویس preview:
`COMMERCE_BROWSER_TEST=1 COMMERCE_RESTORE_TEST=1 npm run test:postgres`.
