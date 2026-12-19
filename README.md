# فروشگاه‌ساز چندمستاجری ایران | فاز صفر
وضعیت: **تحویل مستندات برای بازبینی مالک. هنوز هیچ اپلیکیشن، فروشگاه فعال، درگاه یا سرویس production وجود ندارد.**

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
