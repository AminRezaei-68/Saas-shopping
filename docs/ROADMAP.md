# نقشهٔ راه، وضعیت، ریسک و تصمیم
واحد برآورد نفر-هفتهٔ مهندسی؛ قبل از spike قطعیت ندارد، ظرفیت تیم و انتظار حقوقی/بانک افزوده می‌شود. مالک ادامهٔ فازهای ساخت و تست محلی را تأیید کرده است؛ پیشرفت عملی هر فاز در فایل PROJECT_STATUS.md ثبت می‌شود.

| فاز | هدف/دامنه و وابستگی | وظایف و خروجی | acceptance خودکار و انسانی / DoD | effort، ریسک |
|---|---|---|---|---|
| 0 کشف | brief و منابع | PRD، معماری، تصمیم، ERD، هزینه و traceability | کنترل پیوند/پوشش/ساختار؛ گزارش فارسی و امضای مالک پیش از ساخت | ۱–۲؛ ریسک دسترسی مستند |
| 1 بنیاد | P0 تأییدشده | mono، migrations، tenant و memberships، RLS، Auth+MFA، audit، runner | تست AUTH/TEN دو فروشنده با runtime role، ریسک PII باز نباشد | ۴–۶؛ pool و cache |
| 2 فروشندگان | P1، چک‌لیست حقوقی اولیه | KYC، OTP، قرارداد، approval، staff، تنظیمات فروشگاه | ONB/AUDIT، مدارک خصوصی، version renewal، فرایند اصلاح | ۳–۵؛ الزامات KYC |
| 3 کاتالوگ | P1/P2 | master/offer و SKU، taxonomy و moderation، import، تصاویر، inventory/reservation | CAT/MEDIA/INV، هیچ oversell/مدیا مشترک قابل درز | ۵–۸؛ رقابت و migration |
| 4 فروشگاه | P2/P3 | سه theme، preview/rollback، browse/search، مسیر دامنه و SEO | STORE/UX، مسیر اولیه بدون DNS، آزمون domain owner برای دامنهٔ سفارشی | ۴–۷؛ RTL و دامنه |
| 5 نقدی | P1–P4 و PSP حداقل sandbox | quote→reserve→order، یک آداپتور واقعیِ قابل تأیید، shipping، invoices، returns/refunds | PAY/CHECKOUT، تطبیق دو merchant مجاز و invoice، sign-off قبل live | ۶–۱۰؛ پرداخت نامعلوم |
| 6 اقساط | P5، موافقت حقوقی/تجاری | طرح و snapshot، درخواست و مدارک، approval، down payment، schedule، ledger و reminder | FIN، هیچ قسط تکراری و هیچ وصول ساختگی، regulated launch غیرفعال تا مجوز | ۵–۹؛ قانون و وصول |
| 7 تحلیل | P3/P5؛ اقساطی بعد از P6 | metrics، داشبورد فروشنده/مدیر، drill/CSV/XLSX | BI، گزارش cash/GMV/مانده/درآمد جدا و آزمایش روی دو tenant | ۴–۷؛ کیفیت داده |
| 8 پلن و انطباق پیشرفته | P2/P5؛ کنترل پایه پیش‌تر | trials/entitlements، renewals، grace، شکایت و appeal | BILL و نقش‌ها، عدم حذف خودکار، عدم کمیسیون بی‌مجوز | ۴–۷؛ سیاست expiration |
| 9 readiness | P1–P8 برای عرضهٔ کل؛ rollout نقدی از P5 با گیت اختصاصی | تست load، security review، restore/rollback، on-call، پایلوت تجاری مجاز | RECOVERY و امضای حقوقی/پرداخت/مالک؛ نبود blocker بحرانی | ۴–۷؛ پایداری callback |
| 10 توسعه | پذیرش واقعی و نیاز ثابت‌شده | marketplace opt-in، AI، ERP، مالیات، POS و API | هر قابلیت gate، provider contract، isolation و export | مستقل؛ دامنه متغیر |

تا پایان فاز ۹ در مسیر حداقلی ۴۰–۶۸ نفر-هفتهٔ مهندسی به‌عنوان برآورد جمعی؛ کار موازی و مدت تقویمی به ترکیب تیم، پذیرش و قراردادها وابسته است. هدف اولیه ۲ توسعه‌دهنده + QA/UX/عملیات پاره‌وقت و مشاور حقوقی/حسابداری؛ برای خرید یا قرارداد برآورد جدید لازم است.

برای تفکیک قابلیت‌های محلی و گیت‌های بیرونی، [چک‌لیست تکمیل فروشگاه‌ساز](COMPLETION_CHECKLIST.md) را ببینید.

## Backlog بعد از امضا
1. P1-01: اسکلت محلی، version pin، CI و profile بدون credential؛ DoD نصب قابل تکرار و تست بدون اتصال بیرونی.
2. P1-02: schema tenants/stores/memberships و ADR spike؛ DoD RLS runtime و آزمون رابطهٔ FK و دو فروشگاه مستقل.
3. P1-03: session امن و MFA privileged، permissions و audit؛ DoD انقضا/لغو و رویداد append-only با scope درست.
4. P1-04: context edge/caching/worker/media policy؛ DoD پاک شدن context در pool و replay و TTL.
5. P2-01: lifecycle و توافق نسخه‌دار؛ DoD یک seller پذیرش و فعال/معلق شود و تاریخچه از بین نرود.
6. کار موازیِ غیرکدنویسی: اعتبارسنجی حقوقی/PSP پس از تأیید مالک برای تماس؛ دادهٔ سیاست‌ها در config versioned قرار گیرد.

## تصمیم‌ها در انتظار تأیید
- D01 هسته ماژولار سفارشی PostgreSQL، spike قابل ابطال Medusa؛ انتخاب نهایی بعد از evidence.
- D02 فروشنده به‌عنوان tenant، چند store در schema و یک store فعال در MVP، هویت مشتری store-scoped.
- D03 IRR صحیح و تومان UI؛ تعیین قانون مقادیر غیرمضرب ده و نمونهٔ نسخهٔ درگاه.
- D04 تسویه مستقیم منظور طراحی است؛ بانک/درگاه و نقش حقوقی کسب‌وکار باز. عدم وجوه/کمیسیون/تأمین مالی پلتفرم.
- D05 MVP نقدی قبل از اقساط seller-funded، سه قالب مشخص، host پایه path و دامنه سفارشی بعد از احراز.
- D06 SLA، retention و KYC، تعطیلات قرارداد، مدل سود، قبض و سیاست سناریوهای مرجوعی با مالک و متخصص.
- D07 منشأ backend و runner در دسترس از ایران، بررسی مجوز وابستگی‌ها و هزینه پیش از عقد قرارداد.

## دفتر ریسک
| ریسک | احتمال/اثر پیشنهادی | معیار کاهش، مسئول |
|---|---|---|
| نشت tenant از role/cache/job/files | متوسط / بحرانی | RLS و تضمین tenant روی runtime؛ مسئول امنیت |
| اختلاف ده‌برابری و دوبار پرداخت | متوسط / بحرانی | test units و replay/multi provider، ledger تطبیقی؛ مهندس پرداخت |
| رد callback به‌خاطر دامنه ثبت‌شده یا IP | زیاد / بالا | تضبیق قرارداد دو merchant و probe staging؛ عملیات + پرداخت |
| مسیر اقساط مجاز نباشد | متوسط / بالا | cash-first، پذیرش حقوقی کتبی و قابلیت غیرفعال؛ مالک |
| اختلاف بهای تاریخی با گزارش | متوسط / بالا | snapshots، عدم گزارش سود با داده ناقص؛ مالی |
| خرابی DB/volume یا نبود restore | متوسط / بالا | offsite backup و اجرای بازیابی، load؛ عملیات |
| افشای مدارک یا وابستگی غیرقابل‌دسترسی | متوسط / بالا | KYC جدا، retention و آینه/adapter داخلی؛ امنیت/عملیات |
| افزایش هزینه پشتیبانی | متوسط / متوسط | cohort کوچک، ویزارد و queue triage، بودجه اندازه‌گیری؛ محصول |
 
**وضعیت:** P0 تحویل مستندات و ساخت محلی آغاز شده است. برش‌های پیاده‌شده، شواهد آزمون و گیت‌های باز را در [وضعیت توسعه](../PROJECT_STATUS.md) ببینید. پیشرفت لوکال به‌معنای قبولی کامل فاز یا مجوز عرضه نیست. Git محلی است؛ ادغام با شاخهٔ اصلی یا انتشار تولید به مجوز جدا نیاز دارد.
